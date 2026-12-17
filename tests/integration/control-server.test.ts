import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadAccounts, type FileAccountStore } from "@gamepilot/accounts";
import { Orchestrator } from "@gamepilot/control";
import { FileTaskOptionsStore, FileTaskStateStore } from "@gamepilot/scheduler";
import { startControlServer, type RunningServer } from "../../apps/server/src/server";
import type { AutomationTask, BrowserRuntimeOptions, GameStatusSummary, TaskProbe, TaskResult } from "@gamepilot/core";

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "server", "public");
const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** Backed by a temp file so registry edits can be exercised end to end. */
let store: FileAccountStore;

const task: AutomationTask = {
  id: "demo-task",
  displayName: "Demo",
  minIntervalMs: 1000,
  dailyLimit: 3,
  probe: async (): Promise<TaskProbe> => ({
    ready: true,
    reason: "ready",
    usedToday: null,
    limitToday: null,
    cooldownMs: 0,
  }),
  run: async (): Promise<TaskResult> => ({
    taskId: "demo-task",
    accountId: "demo",
    outcome: "performed",
    detail: "ok",
    startedAt: new Date().toISOString(),
    durationMs: 1,
    before: null,
    after: null,
    cooldownMs: 1000,
  }),
};

const adapter = {
  metadata: { id: "fake-game" },
  openLogin: async () => undefined,
  isAuthenticated: async () => false,
  authenticate: async () => ({ success: true, notice: null, reusedSession: false }),
  ensureReady: async () => true,
  summarise: async (): Promise<GameStatusSummary> => ({
    inWorld: true,
    characterName: "Tester",
    level: 1,
    location: "Nowhere",
    extra: {},
    openWindows: [],
  }),
} as never;

const runtimeOptions: BrowserRuntimeOptions = {
  headless: true,
  viewport: { width: 800, height: 600 },
  deviceScaleFactor: 1,
  timeoutMs: 5000,
  slowMoMs: 0,
  artifactsDir: tmpdir(),
  instrumentCanvas: false,
};

let server: RunningServer;
let orchestrator: Orchestrator;
let stateDir: string;

beforeAll(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "gamepilot-srv-"));
  const registryPath = join(stateDir, "accounts.json");
  await writeFile(
    registryPath,
    JSON.stringify({ accounts: [{ id: "demo", username: "u", password: "p", label: "Demo", server: "S1" }] }),
    "utf8",
  );
  store = loadAccounts({ gameId: "fake-game", path: registryPath });
  orchestrator = new Orchestrator({
    gameId: "fake-game",
    store,
    adapter,
    tasks: [task],
    runtimeOptions,
    taskState: new FileTaskStateStore(join(stateDir, "tasks.json")),
    taskOptions: new FileTaskOptionsStore(join(stateDir, "opts.json")),
    logger: silentLogger,
  });
  await orchestrator.init();
  server = await startControlServer({ orchestrator, publicDir: PUBLIC_DIR, port: 0 });
});

afterAll(async () => {
  await server.close();
  await orchestrator.shutdown();
  await rm(stateDir, { recursive: true, force: true });
});

const get = (path: string): Promise<Response> => fetch(`${server.url}${path}`);
const post = (path: string, body?: unknown): Promise<Response> =>
  fetch(`${server.url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });

describe("binding", () => {
  it("listens on loopback only - the panel has no authentication", () => {
    // A panel that drives real accounts must not be reachable from the LAN.
    expect(server.url.startsWith("http://127.0.0.1:")).toBe(true);
  });
});

describe("GET /api/state", () => {
  it("returns the orchestrator state and recent logs", async () => {
    const response = await get("/api/state");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: { accounts: unknown[] }; logs: unknown[] };
    expect(body.state.accounts).toHaveLength(1);
    expect(Array.isArray(body.logs)).toBe(true);
  });

  it("never caches, so a reload cannot show stale sessions", async () => {
    expect((await get("/api/state")).headers.get("cache-control")).toBe("no-store");
  });

  it("does not leak credentials", async () => {
    const text = await (await get("/api/state")).text();
    expect(text).not.toContain("\"password\"");
    expect(text).not.toContain("p\"");
  });
});

describe("static files", () => {
  it("serves the panel at /", async () => {
    const response = await get("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("GamePilot");
  });

  it("serves assets with the right content type", async () => {
    expect((await get("/app.js")).headers.get("content-type")).toContain("javascript");
    expect((await get("/styles.css")).headers.get("content-type")).toContain("text/css");
  });

  it.each(["/../accounts.json", "/../../.env", "/..%2faccounts.json"])(
    "refuses to escape the public directory: %s",
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("password");
    },
  );

  it("404s an unknown path", async () => {
    expect((await get("/nope.html")).status).toBe(404);
  });
});

describe("account actions", () => {
  it("404s an unknown API route", async () => {
    const response = await get("/api/does-not-exist");
    expect(response.status).toBe(404);
  });

  it("reports an unknown account as a client error, not a crash", async () => {
    const response = await post("/api/accounts/ghost/login");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("Unknown account");
  });

  it("refuses to start a task before sign-in", async () => {
    const response = await post("/api/accounts/demo/tasks/demo-task/start");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("not signed in");
  });

  it("rejects an account id with path characters", async () => {
    expect((await post("/api/accounts/..%2fetc/login")).status).toBe(404);
  });

  it("logout on an idle account succeeds", async () => {
    const response = await post("/api/accounts/demo/logout");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { account: { status: string } }).account.status).toBe("offline");
  });
});

describe("registry edits", () => {
  const remove = (id: string): Promise<Response> =>
    fetch(`${server.url}/api/accounts/${id}`, { method: "DELETE" });

  it("reports the registry as writable", async () => {
    const body = (await (await get("/api/state")).json()) as { state: { registryWritable: boolean } };
    expect(body.state.registryWritable).toBe(true);
  });

  it("adds an account and returns it", async () => {
    const response = await post("/api/accounts", {
      id: "added",
      username: "u2",
      password: "p2",
      label: "Added",
      server: "S2",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { account: { accountId: string; label: string } };
    expect(body.account).toMatchObject({ accountId: "added", label: "Added", server: "S2", status: "offline" });
  });

  it("shows the new account in state, with its tasks wired up", async () => {
    const body = (await (await get("/api/state")).json()) as {
      state: { accounts: { accountId: string; tasks: unknown[] }[] };
    };
    const added = body.state.accounts.find((account) => account.accountId === "added");
    expect(added?.tasks).toHaveLength(1);
  });

  it("never echoes the password back", async () => {
    const text = await (await get("/api/state")).text();
    expect(text).not.toContain("p2");
  });

  it.each([
    ["duplicate id", { id: "added", username: "u", password: "p" }],
    ["unsafe id", { id: "../escape", username: "u", password: "p" }],
    ["missing password", { id: "nopass", username: "u", password: "" }],
    ["missing username", { id: "nouser", username: "", password: "p" }],
  ])("rejects %s with a client error", async (_case, payload) => {
    const response = await post("/api/accounts", payload);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error.length).toBeGreaterThan(0);
  });

  it("removes an account", async () => {
    expect((await remove("added")).status).toBe(200);
    const body = (await (await get("/api/state")).json()) as { state: { accounts: { accountId: string }[] } };
    expect(body.state.accounts.map((account) => account.accountId)).toEqual(["demo"]);
  });

  it("rejects removing an unknown account", async () => {
    const response = await remove("ghost");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("Unknown account");
  });
});

describe("reveal and hide", () => {
  it("refuses to reveal an account that is not signed in", async () => {
    const response = await post("/api/accounts/demo/reveal");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("not signed in");
  });

  it("hiding a background session is a no-op, not an error", async () => {
    const response = await post("/api/accounts/demo/hide");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { account: { visible: boolean } }).account.visible).toBe(false);
  });

  it("reports accounts as background by default", async () => {
    const body = (await (await get("/api/state")).json()) as {
      state: { canReveal: boolean; accounts: { visible: boolean }[] };
    };
    expect(body.state.canReveal).toBe(true);
    expect(body.state.accounts.every((account) => !account.visible)).toBe(true);
  });
});

describe("GET /api/events", () => {
  it("opens an SSE stream and immediately sends the current state", async () => {
    const controller = new AbortController();
    const response = await fetch(`${server.url}/api/events`, { signal: controller.signal });
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    // Read until the first data frame arrives.
    for (let attempt = 0; attempt < 5 && !buffer.includes("data:"); attempt += 1) {
      const { value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: true });
    }
    controller.abort();

    expect(buffer).toContain("data:");
    const line = buffer.split("\n").find((entry) => entry.startsWith("data:"))!;
    const payload = JSON.parse(line.slice(5)) as { type: string };
    expect(payload.type).toBe("state");
  });
});

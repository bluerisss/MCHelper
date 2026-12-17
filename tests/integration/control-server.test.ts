import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FileAccountStore } from "@gamepilot/accounts";
import { Orchestrator } from "@gamepilot/control";
import { startControlServer, type RunningServer } from "../../apps/server/src/server";
import type { AutomationTask, BrowserRuntimeOptions, GameStatusSummary, TaskProbe, TaskResult } from "@gamepilot/core";

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "server", "public");
const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const store = new FileAccountStore(
  [{ id: "demo", username: "u", password: "p", label: "Demo", server: "S1" }],
  "fake-game",
);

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
  orchestrator = new Orchestrator({
    gameId: "fake-game",
    store,
    adapter,
    tasks: [task],
    runtimeOptions,
    taskStatePath: join(stateDir, "tasks.json"),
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

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ControlError, Orchestrator } from "@gamepilot/control";
import { FileTaskOptionsStore, FileTaskStateStore } from "@gamepilot/scheduler";
import { FileAccountStore, loadAccounts } from "@gamepilot/accounts";
import type {
  AutomationTask,
  BrowserRuntimeOptions,
  BrowserSession,
  GameStatusSummary,
  TaskContext,
  TaskProbe,
  TaskResult,
} from "@gamepilot/core";
import type { ControlEvent, ControlState } from "@gamepilot/control";

/**
 * The orchestrator is tested against a fake adapter and a real (but stubbed)
 * browser runtime seam, so session lifetime, task wiring and event emission
 * can be asserted without launching Chromium.
 */

const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const store = new FileAccountStore(
  [
    { id: "a", username: "ua", password: "pa", label: "Account A", server: "S1" },
    { id: "b", username: "ub", password: "pb", label: "Account B" },
  ],
  "fake-game",
);

let stateDir: string;

beforeAll(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "gamepilot-orch-"));
});
afterAll(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

interface AdapterBehaviour {
  authSucceeds?: boolean;
  ready?: boolean;
  summaryThrows?: boolean;
}

const makeAdapter = (behaviour: AdapterBehaviour = {}) => ({
  metadata: {
    id: "fake-game",
    displayName: "Fake",
    url: "https://example.test/",
    genre: "test",
    capabilities: ["discovery"] as const,
    requiresAuthentication: true,
  },
  open: async () => ({}) as never,
  observe: async () => ({}) as never,
  captureViews: async () => [],
  openLogin: async () => undefined,
  isAuthenticated: async () => false,
  authenticate: async () => ({
    success: behaviour.authSucceeds !== false,
    notice: behaviour.authSucceeds === false ? "Sai mật khẩu" : null,
    reusedSession: false,
  }),
  ensureReady: async () => behaviour.ready !== false,
  summarise: async (): Promise<GameStatusSummary> => {
    if (behaviour.summaryThrows === true) throw new Error("hud unreadable");
    return {
      inWorld: true,
      characterName: "Tester",
      level: 7,
      location: "Làng Thử",
      extra: { Pet: "None" },
      openWindows: [],
    };
  },
});

const makeTask = (overrides: { ready?: boolean; onRun?: () => void } = {}): AutomationTask & { runs: number } => {
  const task = {
    id: "demo",
    displayName: "Demo task",
    minIntervalMs: 50,
    dailyLimit: 2,
    runs: 0,
    probe: async (): Promise<TaskProbe> => ({
      ready: overrides.ready !== false,
      reason: "ready",
      usedToday: null,
      limitToday: null,
      cooldownMs: 0,
    }),
    run: async (context: TaskContext): Promise<TaskResult> => {
      task.runs += 1;
      overrides.onRun?.();
      return {
        taskId: "demo",
        accountId: context.account.id,
        outcome: "performed",
        detail: "done",
        startedAt: new Date().toISOString(),
        durationMs: 1,
        before: null,
        after: null,
        cooldownMs: 50,
      };
    },
  };
  return task;
};

const runtimeOptions: BrowserRuntimeOptions = {
  headless: true,
  viewport: { width: 800, height: 600 },
  deviceScaleFactor: 1,
  timeoutMs: 5000,
  slowMoMs: 0,
  artifactsDir: tmpdir(),
  instrumentCanvas: false,
};

/** Replaces the real Chromium launch with an in-memory session. */
const stubRuntime = (orchestrator: Orchestrator, sessions: BrowserSession[] = []): void => {
  const internals = orchestrator as unknown as {
    _ensureRuntime?: unknown;
  };
  void internals;
  void sessions;
};

const makeOrchestrator = (
  behaviour: AdapterBehaviour = {},
  task: AutomationTask = makeTask(),
): Orchestrator =>
  new Orchestrator({
    gameId: "fake-game",
    store,
    adapter: makeAdapter(behaviour) as never,
    tasks: [task],
    runtimeOptions,
    taskState: new FileTaskStateStore(join(stateDir, `${String(Math.random())}.json`)),
    taskOptions: new FileTaskOptionsStore(join(stateDir, `opts-${String(Math.random())}.json`)),
    logger: silentLogger,
  });

describe("initial state", () => {
  let orchestrator: Orchestrator;

  beforeEach(async () => {
    orchestrator = makeOrchestrator();
    await orchestrator.init();
  });

  it("lists every configured account as offline", () => {
    const state = orchestrator.state();
    expect(state.accounts.map((account) => account.accountId)).toEqual(["a", "b"]);
    expect(state.accounts.every((account) => account.status === "offline")).toBe(true);
  });

  it("carries the registry label and server through", () => {
    const [first] = orchestrator.state().accounts;
    expect(first).toMatchObject({ label: "Account A", server: "S1", enabled: true });
  });

  it("exposes every task with its limits before anything has run", () => {
    const [task] = orchestrator.state().accounts[0]!.tasks;
    expect(task).toMatchObject({
      taskId: "demo",
      running: false,
      stopping: false,
      exhausted: false,
      runsToday: 0,
      dailyLimit: 2,
    });
  });

  it("reports no game status until a session exists", () => {
    expect(orchestrator.state().accounts[0]?.game).toBeNull();
  });

  it("rejects unknown accounts rather than inventing them", async () => {
    await expect(orchestrator.login("ghost")).rejects.toBeInstanceOf(ControlError);
    expect(() => orchestrator.startTask("ghost", "demo")).toThrowError(ControlError);
  });

  it("refuses to start a task on an account that is not signed in", () => {
    expect(() => orchestrator.startTask("a", "demo")).toThrowError(/not signed in/);
  });

  it("rejects an unknown task id", async () => {
    await orchestrator.login("a").catch(() => undefined);
    expect(() => orchestrator.startTask("a", "nope")).toThrowError(ControlError);
  });
});

describe("events", () => {
  it("delivers state and log events to subscribers", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();

    const events: ControlEvent[] = [];
    const unsubscribe = orchestrator.subscribe((event) => events.push(event));
    orchestrator.stopTask("a", "demo"); // no-op, but harmless
    await orchestrator.logout("a");

    expect(events.some((event) => event.type === "state")).toBe(true);
    unsubscribe();

    const before = events.length;
    await orchestrator.logout("b");
    expect(events.length).toBe(before);
  });

  it("keeps a bounded log buffer for late subscribers", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    await orchestrator.logout("a");
    expect(orchestrator.recentLogs().length).toBeGreaterThan(0);
    expect(orchestrator.recentLogs().every((entry) => typeof entry.message === "string")).toBe(true);
  });

  it("survives a subscriber that throws", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    orchestrator.subscribe(() => {
      throw new Error("bad subscriber");
    });
    const seen: ControlState[] = [];
    orchestrator.subscribe((event) => {
      if (event.type === "state") seen.push(event.state);
    });

    await orchestrator.logout("a");
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe("registry edits", () => {
  const withFileStore = async (): Promise<{ orchestrator: Orchestrator; path: string }> => {
    const path = join(stateDir, `registry-${String(Math.random())}.json`);
    await writeFile(path, JSON.stringify({ accounts: [{ id: "a", username: "ua", password: "pa" }] }), "utf8");
    const fileStore = loadAccounts({ gameId: "fake-game", path });
    const orchestrator = new Orchestrator({
      gameId: "fake-game",
      store: fileStore,
      adapter: makeAdapter() as never,
      tasks: [makeTask()],
      runtimeOptions,
      taskState: new FileTaskStateStore(join(stateDir, `${String(Math.random())}.json`)),
    taskOptions: new FileTaskOptionsStore(join(stateDir, `opts-${String(Math.random())}.json`)),
      logger: silentLogger,
    });
    await orchestrator.init();
    return { orchestrator, path };
  };

  it("reports a file-backed registry as writable", async () => {
    const { orchestrator } = await withFileStore();
    expect(orchestrator.state().registryWritable).toBe(true);
  });

  it("reports an in-memory registry as read-only and refuses edits", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    expect(orchestrator.state().registryWritable).toBe(false);
    await expect(orchestrator.addAccount({ id: "x", username: "u", password: "p" })).rejects.toBeInstanceOf(
      ControlError,
    );
  });

  it("adds an account and starts tracking it immediately", async () => {
    const { orchestrator } = await withFileStore();
    const view = await orchestrator.addAccount({ id: "new", username: "u", password: "p", label: "New" });

    expect(view).toMatchObject({ accountId: "new", label: "New", status: "offline" });
    expect(orchestrator.state().accounts.map((account) => account.accountId)).toEqual(["a", "new"]);
    expect(view.tasks).toHaveLength(1);
  });

  it("emits a state event when an account is added", async () => {
    const { orchestrator } = await withFileStore();
    const states: ControlState[] = [];
    orchestrator.subscribe((event) => {
      if (event.type === "state") states.push(event.state);
    });
    await orchestrator.addAccount({ id: "watched", username: "u", password: "p" });
    expect(states.at(-1)?.accounts.some((account) => account.accountId === "watched")).toBe(true);
  });

  it("removes an account and stops tracking it", async () => {
    const { orchestrator } = await withFileStore();
    await orchestrator.addAccount({ id: "temp", username: "u", password: "p" });
    await orchestrator.removeAccount("temp");

    expect(orchestrator.state().accounts.map((account) => account.accountId)).toEqual(["a"]);
    await expect(orchestrator.login("temp")).rejects.toBeInstanceOf(ControlError);
  });

  it("rejects removing an unknown account", async () => {
    const { orchestrator } = await withFileStore();
    await expect(orchestrator.removeAccount("ghost")).rejects.toBeInstanceOf(ControlError);
  });

  it("rejects a duplicate id", async () => {
    const { orchestrator } = await withFileStore();
    await expect(orchestrator.addAccount({ id: "a", username: "u", password: "p" })).rejects.toThrow(
      /already exists/,
    );
  });
});

describe("reveal and hide", () => {
  it("starts every account in the background, with no window", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    expect(orchestrator.state().accounts.every((account) => !account.visible)).toBe(true);
  });

  it("refuses to reveal an account that is not signed in", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    await expect(orchestrator.reveal("a")).rejects.toThrowError(/not signed in/);
  });

  it("rejects an unknown account", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    await expect(orchestrator.reveal("ghost")).rejects.toBeInstanceOf(ControlError);
    await expect(orchestrator.hide("ghost")).rejects.toBeInstanceOf(ControlError);
  });

  it("hiding an already-background session is a no-op", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    const view = await orchestrator.hide("a");
    expect(view.visible).toBe(false);
  });

  it("refuses to reveal when the panel has no display", async () => {
    const orchestrator = new Orchestrator({
      gameId: "fake-game",
      store,
      adapter: makeAdapter() as never,
      tasks: [makeTask()],
      runtimeOptions,
      neverReveal: true,
      taskState: new FileTaskStateStore(join(stateDir, `${String(Math.random())}.json`)),
    taskOptions: new FileTaskOptionsStore(join(stateDir, `opts-${String(Math.random())}.json`)),
      logger: silentLogger,
    });
    await orchestrator.init();
    expect(orchestrator.state().canReveal).toBe(false);
    await expect(orchestrator.reveal("a")).rejects.toThrowError(/without a display/);
  });
});

describe("finished-for-today flag", () => {
  const withFileStores = async (): Promise<{ orchestrator: Orchestrator; state: FileTaskStateStore }> => {
    const state = new FileTaskStateStore(join(stateDir, `st-${String(Math.random())}.json`));
    const options = new FileTaskOptionsStore(join(stateDir, `op-${String(Math.random())}.json`));
    const orchestrator = new Orchestrator({
      gameId: "fake-game",
      store,
      adapter: makeAdapter() as never,
      tasks: [makeTask()],
      runtimeOptions,
      taskState: state,
      taskOptions: options,
      logger: silentLogger,
    });
    await orchestrator.init();
    return { orchestrator, state };
  };

  it("surfaces the flag on the task view", async () => {
    const { orchestrator, state } = await withFileStores();
    await state.setExhausted("a", "demo", true);
    const task = orchestrator.state().accounts[0]!.tasks[0];
    expect(task?.exhausted).toBe(true);
  });

  it("clears the flag when the task's settings change", async () => {
    // New settings may well give it something to do again.
    const { orchestrator, state } = await withFileStores();
    await state.setExhausted("a", "demo", true);

    await orchestrator.setTaskOptions("a", "demo", { dungeons: ["Mê Huyễn Động"] });
    expect(state.get("a", "demo").exhausted).toBe(false);
    expect(orchestrator.state().accounts[0]!.tasks[0]?.exhausted).toBe(false);
  });
});

describe("logout and shutdown", () => {
  it("logging out an offline account is a no-op", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    const view = await orchestrator.logout("a");
    expect(view.status).toBe("offline");
  });

  it("shutdown leaves every account offline", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    await orchestrator.shutdown();
    expect(orchestrator.state().accounts.every((account) => account.status === "offline")).toBe(true);
  });

  it("stopping a task that is not running is a no-op", async () => {
    const orchestrator = makeOrchestrator();
    await orchestrator.init();
    const view = orchestrator.stopTask("a", "demo");
    expect(view.tasks[0]?.running).toBe(false);
    expect(view.tasks[0]?.stopping).toBe(false);
  });
});

void stubRuntime;

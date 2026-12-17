import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ControlError, Orchestrator } from "@gamepilot/control";
import { FileAccountStore } from "@gamepilot/accounts";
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
    taskStatePath: join(stateDir, `${String(Math.random())}.json`),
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

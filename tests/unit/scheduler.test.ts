import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FileTaskStateStore,
  TaskLoop,
  formatDuration,
  gate,
  resolveLimits,
  runTaskOnce,
  localDay,
} from "@gamepilot/scheduler";
import type {
  Account,
  AutomationTask,
  BrowserSession,
  TaskContext,
  TaskProbe,
  TaskResult,
  TaskState,
} from "@gamepilot/core";

const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const account = (id: string): Account => ({
  id,
  label: id,
  gameId: "test",
  server: null,
  enabled: true,
});

const state = (overrides: Partial<TaskState> = {}): TaskState => ({
  taskId: "t",
  accountId: "a",
  day: localDay(),
  runsToday: 0,
  lastRunAt: null,
  lastPerformedAt: null,
  lastOutcome: null,
  exhausted: false,
  counters: {},
  ...overrides,
});

describe("resolveLimits", () => {
  const task = { dailyLimit: 20, minIntervalMs: 600_000 } as AutomationTask;

  it("uses the task's own limits by default", () => {
    expect(resolveLimits(task)).toEqual({ dailyLimit: 20, minIntervalMs: 600_000 });
  });

  it("lets an override lower the daily limit", () => {
    expect(resolveLimits(task, { dailyLimit: 5 }).dailyLimit).toBe(5);
  });

  it("refuses to raise the daily limit above the task's", () => {
    expect(resolveLimits(task, { dailyLimit: 999 }).dailyLimit).toBe(20);
  });

  it("lets an override lengthen the interval", () => {
    expect(resolveLimits(task, { minIntervalMs: 900_000 }).minIntervalMs).toBe(900_000);
  });

  it("refuses to shorten the interval below the task's", () => {
    expect(resolveLimits(task, { minIntervalMs: 1000 }).minIntervalMs).toBe(600_000);
  });
});

describe("gate", () => {
  const limits = { dailyLimit: 20, minIntervalMs: 600_000 };

  it("allows a first run", () => {
    expect(gate(state(), limits).allowed).toBe(true);
  });

  it("blocks once the daily limit is reached", () => {
    const decision = gate(state({ runsToday: 20 }), limits);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("đủ lượt");
    expect(decision.retryInMs).toBeNull();
  });

  it("blocks inside the interval and says how long is left", () => {
    const now = Date.now();
    const decision = gate(state({ lastPerformedAt: new Date(now - 60_000).toISOString() }), limits, now);
    expect(decision.allowed).toBe(false);
    expect(decision.retryInMs).toBe(540_000);
  });

  it("allows again once the interval has passed", () => {
    const now = Date.now();
    const decision = gate(state({ lastPerformedAt: new Date(now - 700_000).toISOString() }), limits, now);
    expect(decision.allowed).toBe(true);
  });

  it("does not let an attempt that did nothing impose a wait", () => {
    // Regression: a blocked attempt used to start the pacing clock, so a
    // single transient failure cost ten minutes of the day's allowance.
    const now = Date.now();
    const blocked = state({ lastRunAt: new Date(now - 1000).toISOString(), lastPerformedAt: null });
    expect(gate(blocked, limits, now).allowed).toBe(true);
  });

  it("ignores an unparseable timestamp rather than blocking forever", () => {
    expect(gate(state({ lastPerformedAt: "not-a-date" }), limits).allowed).toBe(true);
  });

  it("blocks a task that reported itself finished, with no retry", () => {
    // A task's real limit can sit outside the gate's view, so this flag wins
    // over the run count.
    const decision = gate(state({ exhausted: true, runsToday: 0 }), limits);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("xong hôm nay");
    expect(decision.retryInMs).toBeNull();
  });
});

describe("FileTaskStateStore", () => {
  let dir: string;
  let store: FileTaskStateStore;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gamepilot-tasks-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    store = new FileTaskStateStore(join(dir, `${String(Math.random())}.json`));
    await store.load();
  });

  it("starts at zero for an unknown account", () => {
    expect(store.get("a", "t")).toMatchObject({ runsToday: 0, lastRunAt: null });
  });

  it("counts only performed runs against the quota", async () => {
    await store.record("a", "t", "performed");
    await store.record("a", "t", "skipped");
    await store.record("a", "t", "failed");
    await store.record("a", "t", "blocked");
    expect(store.get("a", "t").runsToday).toBe(1);
  });

  it("records the last outcome even when it did not count", async () => {
    await store.record("a", "t", "skipped");
    expect(store.get("a", "t")).toMatchObject({ runsToday: 0, lastOutcome: "skipped" });
  });

  it("keeps named sub-counters, for tasks whose limit is per item", async () => {
    await store.bump("a", "t", "dungeon:Mê Huyễn Động");
    await store.bump("a", "t", "dungeon:Mê Huyễn Động");
    await store.bump("a", "t", "dungeon:Lục Tiên Cảnh");

    const state = store.get("a", "t");
    expect(state.counters["dungeon:Mê Huyễn Động"]).toBe(2);
    expect(state.counters["dungeon:Lục Tiên Cảnh"]).toBe(1);
    // Sub-counters are independent of the task's own run count.
    expect(state.runsToday).toBe(0);
  });

  it("persists sub-counters and resets them with the day", async () => {
    const path = join(dir, "counters.json");
    const first = new FileTaskStateStore(path);
    await first.load();
    await first.bump("a", "t", "x", 3);

    const second = new FileTaskStateStore(path);
    await second.load();
    expect(second.get("a", "t").counters["x"]).toBe(3);

    const raw = JSON.parse(await readFile(path, "utf8")) as { entries: Record<string, TaskState> };
    raw.entries["a::t"] = { ...raw.entries["a::t"]!, day: "2000-01-01" };
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, JSON.stringify(raw), "utf8");

    const third = new FileTaskStateStore(path);
    await third.load();
    expect(third.get("a", "t").counters).toEqual({});
  });

  it("only advances the pacing clock for a performed run", async () => {
    await store.record("a", "t", "blocked");
    expect(store.get("a", "t").lastPerformedAt).toBeNull();
    expect(store.get("a", "t").lastRunAt).not.toBeNull();

    await store.record("a", "t", "performed");
    expect(store.get("a", "t").lastPerformedAt).not.toBeNull();
  });

  it("keeps accounts and tasks separate", async () => {
    await store.record("a", "t", "performed");
    expect(store.get("b", "t").runsToday).toBe(0);
    expect(store.get("a", "other").runsToday).toBe(0);
  });

  it("persists across instances", async () => {
    const path = join(dir, "persist.json");
    const first = new FileTaskStateStore(path);
    await first.load();
    await first.record("a", "t", "performed");

    const second = new FileTaskStateStore(path);
    await second.load();
    expect(second.get("a", "t").runsToday).toBe(1);
    expect(JSON.parse(await readFile(path, "utf8"))).toHaveProperty("entries");
  });

  it("resets counters when the stored day is not today", async () => {
    const path = join(dir, "stale.json");
    const first = new FileTaskStateStore(path);
    await first.load();
    await first.record("a", "t", "performed");
    // Rewrite the persisted day to yesterday.
    const raw = JSON.parse(await readFile(path, "utf8")) as { entries: Record<string, TaskState> };
    raw.entries["a::t"] = { ...raw.entries["a::t"]!, day: "2000-01-01" };
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, JSON.stringify(raw), "utf8");

    const second = new FileTaskStateStore(path);
    await second.load();
    expect(second.get("a", "t").runsToday).toBe(0);
  });

  it("records and clears the finished-for-today flag", async () => {
    expect(store.get("a", "t").exhausted).toBe(false);
    await store.setExhausted("a", "t", true);
    expect(store.get("a", "t").exhausted).toBe(true);
    await store.setExhausted("a", "t", false);
    expect(store.get("a", "t").exhausted).toBe(false);
  });

  it("keeps the finished flag across a reload, and drops it with the day", async () => {
    const path = join(dir, "exhausted.json");
    const first = new FileTaskStateStore(path);
    await first.load();
    await first.setExhausted("a", "t", true);

    const second = new FileTaskStateStore(path);
    await second.load();
    expect(second.get("a", "t").exhausted).toBe(true);

    const raw = JSON.parse(await readFile(path, "utf8")) as { entries: Record<string, TaskState> };
    raw.entries["a::t"] = { ...raw.entries["a::t"]!, day: "2000-01-01" };
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, JSON.stringify(raw), "utf8");

    const third = new FileTaskStateStore(path);
    await third.load();
    expect(third.get("a", "t").exhausted).toBe(false);
  });

  it("starts clean when the file is corrupt rather than failing the run", async () => {
    const path = join(dir, "corrupt.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, "{{{not json", "utf8");
    const corrupt = new FileTaskStateStore(path);
    await corrupt.load();
    expect(corrupt.get("a", "t").runsToday).toBe(0);
  });
});

/** Minimal task whose behaviour the test controls. */
const makeTask = (behaviour: {
  probe?: Partial<TaskProbe>;
  outcome?: TaskResult["outcome"];
  onRun?: () => void;
  throwOnProbe?: boolean;
  throwOnRun?: boolean;
}): AutomationTask & { runCount: number } => {
  const task = {
    id: "t",
    displayName: "Test task",
    minIntervalMs: 600_000,
    dailyLimit: 20,
    runCount: 0,
    probe: async (): Promise<TaskProbe> => {
      if (behaviour.throwOnProbe === true) throw new Error("probe exploded");
      return {
        ready: true,
        reason: "ready",
        usedToday: null,
        limitToday: null,
        cooldownMs: 0,
        ...behaviour.probe,
      };
    },
    run: async (context: TaskContext): Promise<TaskResult> => {
      task.runCount += 1;
      behaviour.onRun?.();
      if (behaviour.throwOnRun === true) throw new Error("run exploded");
      return {
        taskId: "t",
        accountId: context.account.id,
        outcome: behaviour.outcome ?? "performed",
        detail: "ok",
        startedAt: new Date().toISOString(),
        durationMs: 1,
        before: null,
        after: null,
        cooldownMs: 600_000,
      };
    },
  };
  return task;
};

const makeContext = (id = "a", dryRun = false): TaskContext => ({
  account: account(id),
  session: {} as BrowserSession,
  logger: silentLogger,
  dryRun,
  options: {},
});

describe("runTaskOnce", () => {
  let store: FileTaskStateStore;
  const limits = { dailyLimit: 20, minIntervalMs: 600_000 };

  beforeEach(async () => {
    store = new FileTaskStateStore(join(tmpdir(), `gamepilot-once-${String(Math.random())}.json`));
    await store.load();
  });

  it("runs and records a performed outcome", async () => {
    const task = makeTask({});
    const result = await runTaskOnce({ task, context: makeContext(), store, limits });
    expect(result.outcome).toBe("performed");
    expect(store.get("a", "t").runsToday).toBe(1);
  });

  it("does not run when the local gate blocks it", async () => {
    const task = makeTask({});
    await store.record("a", "t", "performed");
    const result = await runTaskOnce({ task, context: makeContext(), store, limits });
    expect(result.outcome).toBe("skipped");
    expect(task.runCount).toBe(0);
  });

  it("does not run when the task's own probe says it is not ready", async () => {
    const task = makeTask({ probe: { ready: false, reason: "cooldown running", cooldownMs: 300_000 } });
    const result = await runTaskOnce({ task, context: makeContext(), store, limits });
    expect(result.outcome).toBe("skipped");
    expect(result.detail).toBe("cooldown running");
    expect(result.cooldownMs).toBe(300_000);
    expect(task.runCount).toBe(0);
  });

  it("never acts in dry-run mode", async () => {
    const task = makeTask({});
    const result = await runTaskOnce({ task, context: makeContext("a", true), store, limits });
    expect(result.outcome).toBe("skipped");
    expect(result.detail).toContain("sẽ chạy ngay");
    expect(task.runCount).toBe(0);
    expect(store.get("a", "t").runsToday).toBe(0);
  });

  it("records a task that reports itself finished, and stops asking", async () => {
    const task = makeTask({ probe: { ready: false, reason: "hết lượt", exhausted: true } });
    const result = await runTaskOnce({ task, context: makeContext(), store, limits });

    expect(result.outcome).toBe("skipped");
    expect(result.exhausted).toBe(true);
    expect(result.cooldownMs).toBeNull();
    expect(store.get("a", "t").exhausted).toBe(true);

    // The gate now short-circuits before the task is even probed.
    const second = await runTaskOnce({ task, context: makeContext(), store, limits });
    expect(second.detail).toContain("xong hôm nay");
    expect(task.runCount).toBe(0);
  });

  it("turns a thrown probe into a failure instead of crashing", async () => {
    const task = makeTask({ throwOnProbe: true });
    const result = await runTaskOnce({ task, context: makeContext(), store, limits });
    expect(result.outcome).toBe("failed");
    expect(result.detail).toContain("probe exploded");
  });

  it("turns a thrown run into a failure that does not consume quota", async () => {
    const task = makeTask({ throwOnRun: true });
    const result = await runTaskOnce({ task, context: makeContext(), store, limits });
    expect(result.outcome).toBe("failed");
    expect(store.get("a", "t").runsToday).toBe(0);
  });
});

describe("TaskLoop", () => {
  const limits = { dailyLimit: 3, minIntervalMs: 10 };

  const freshStore = async (): Promise<FileTaskStateStore> => {
    const store = new FileTaskStateStore(join(tmpdir(), `gamepilot-loop-${String(Math.random())}.json`));
    await store.load();
    return store;
  };

  it("runs until the daily quota is spent, then stops on its own", async () => {
    const store = await freshStore();
    const task = makeTask({});
    const loop = new TaskLoop({ task, store, limits, logger: silentLogger, maxSleepMs: 5 });

    const summary = await loop.run([makeContext("a")]);
    expect(summary.performed).toBe(3);
    expect(task.runCount).toBe(3);
    expect(summary.stoppedBecause).toContain("hết lượt");
  });

  it("honours maxPasses", async () => {
    const store = await freshStore();
    const task = makeTask({});
    const loop = new TaskLoop({ task, store, limits, logger: silentLogger, maxPasses: 1, maxSleepMs: 5 });

    const summary = await loop.run([makeContext("a")]);
    expect(summary.passes).toBe(1);
    expect(task.runCount).toBe(1);
  });

  it("serves every account each pass", async () => {
    const store = await freshStore();
    const task = makeTask({});
    const loop = new TaskLoop({ task, store, limits, logger: silentLogger, maxPasses: 1, maxSleepMs: 5 });

    const summary = await loop.run([makeContext("a"), makeContext("b"), makeContext("c")]);
    expect(summary.results.map((result) => result.accountId)).toEqual(["a", "b", "c"]);
  });

  it("stops promptly when asked, mid-run", async () => {
    const store = await freshStore();
    const loop = new TaskLoop({
      task: makeTask({ onRun: () => loop.stop("interrupted by operator") }),
      store,
      limits,
      logger: silentLogger,
      maxSleepMs: 5,
    });

    const summary = await loop.run([makeContext("a")]);
    expect(summary.stoppedBecause).toBe("interrupted by operator");
    expect(summary.performed).toBe(1);
  });

  it("ends as soon as a task reports it is finished for the day", async () => {
    const store = await freshStore();
    const task = makeTask({ probe: { ready: false, reason: "hết lượt", exhausted: true } });
    const loop = new TaskLoop({ task, store, limits, logger: silentLogger, maxSleepMs: 5 });

    const summary = await loop.run([makeContext("a")]);
    // One pass, then out - not maxPasses, and no sleeping until midnight.
    expect(summary.passes).toBe(1);
    expect(summary.performed).toBe(0);
    expect(task.runCount).toBe(0);
  });

  it("keeps serving accounts that are not finished", async () => {
    const store = await freshStore();
    await store.setExhausted("a", "t", true);
    const task = makeTask({});
    const loop = new TaskLoop({ task, store, limits, logger: silentLogger, maxPasses: 1, maxSleepMs: 5 });

    const summary = await loop.run([makeContext("a"), makeContext("b")]);
    expect(summary.results.find((result) => result.accountId === "a")?.outcome).toBe("skipped");
    expect(summary.results.find((result) => result.accountId === "b")?.outcome).toBe("performed");
  });

  it("does not spin when the task is never ready", async () => {
    const store = await freshStore();
    const task = makeTask({ probe: { ready: false, reason: "cooldown", cooldownMs: 5 } });
    const loop = new TaskLoop({ task, store, limits, logger: silentLogger, maxPasses: 3, maxSleepMs: 5 });

    const summary = await loop.run([makeContext("a")]);
    expect(summary.performed).toBe(0);
    expect(summary.skipped).toBe(3);
    expect(task.runCount).toBe(0);
  });
});

describe("formatDuration", () => {
  it.each([
    [500, "500ms"],
    [5000, "5s"],
    [65_000, "1m05s"],
    [600_000, "10m00s"],
  ])("formats %dms as %s", (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

import type { AutomationTask, TaskContext, TaskResult, TaskState } from "@gamepilot/core";
import type { FileTaskStateStore } from "./state-store";

export interface TaskLimits {
  /** Overrides the task's own daily ceiling. Never raises it above the task's. */
  readonly dailyLimit: number;
  /** Overrides the task's minimum gap. Never shortens it below the task's. */
  readonly minIntervalMs: number;
}

export const resolveLimits = (task: AutomationTask, overrides: Partial<TaskLimits> = {}): TaskLimits => ({
  // Overrides may only make the automation *gentler*, never more aggressive.
  dailyLimit: Math.min(task.dailyLimit, overrides.dailyLimit ?? task.dailyLimit),
  minIntervalMs: Math.max(task.minIntervalMs, overrides.minIntervalMs ?? 0),
});

export interface GateDecision {
  readonly allowed: boolean;
  readonly reason: string;
  /** When blocked by pacing, how long to wait before asking again. */
  readonly retryInMs: number | null;
}

/**
 * Decides whether a task may run right now, from local bookkeeping alone.
 *
 * This runs before the task touches the page, so a restart loop or a
 * misconfigured interval is stopped before it can spend quota.
 */
export const gate = (state: TaskState, limits: TaskLimits, now = Date.now()): GateDecision => {
  // `retryInMs: null` means "not today" rather than "wait a bit", which is
  // what tells the loop to finish instead of sleeping.
  if (state.exhausted) {
    return { allowed: false, reason: "đã xong hôm nay", retryInMs: null };
  }
  if (state.runsToday >= limits.dailyLimit) {
    return {
      allowed: false,
      reason: `đã đủ lượt hôm nay (${String(state.runsToday)}/${String(limits.dailyLimit)})`,
      retryInMs: null,
    };
  }
  if (state.lastPerformedAt !== null) {
    const elapsed = now - Date.parse(state.lastPerformedAt);
    if (Number.isFinite(elapsed) && elapsed < limits.minIntervalMs) {
      const remaining = limits.minIntervalMs - elapsed;
      return {
        allowed: false,
        reason: `còn ${formatDuration(remaining)} nữa (giãn cách ${formatDuration(limits.minIntervalMs)})`,
        retryInMs: remaining,
      };
    }
  }
  return { allowed: true, reason: "trong hạn mức và đúng giãn cách", retryInMs: null };
};

export interface RunOnceOptions {
  readonly task: AutomationTask;
  readonly context: TaskContext;
  readonly store: FileTaskStateStore;
  readonly limits: TaskLimits;
}

/**
 * Runs a task at most once for one account, applying both the local gate and
 * whatever the game itself reports.
 *
 * The game's own numbers take precedence: if it says the allowance is spent or
 * a cooldown is running, that is the answer regardless of local counters.
 */
export const runTaskOnce = async (options: RunOnceOptions): Promise<TaskResult> => {
  const { task, context, store, limits } = options;
  const startedAt = new Date().toISOString();
  const started = Date.now();

  const skip = (detail: string, cooldownMs: number | null): TaskResult => ({
    taskId: task.id,
    accountId: context.account.id,
    outcome: "skipped",
    detail,
    startedAt,
    durationMs: Date.now() - started,
    before: null,
    after: null,
    cooldownMs,
  });

  const decision = gate(store.get(context.account.id, task.id), limits);
  if (!decision.allowed) {
    context.logger.info(`[${context.account.id}] ${task.id}: bỏ qua - ${decision.reason}`);
    return skip(decision.reason, decision.retryInMs);
  }

  let probe;
  try {
    probe = await task.probe(context);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    context.logger.error(`[${context.account.id}] ${task.id}: lỗi khi kiểm tra - ${detail}`);
    const result: TaskResult = {
      taskId: task.id,
      accountId: context.account.id,
      outcome: "failed",
      detail: `lỗi khi kiểm tra: ${detail}`,
      startedAt,
      durationMs: Date.now() - started,
      before: null,
      after: null,
      cooldownMs: null,
    };
    await store.record(context.account.id, task.id, "failed");
    return result;
  }

  if (!probe.ready) {
    // A task that says it is finished for the day is recorded as such, so the
    // loop stops and the panel can say so without re-probing.
    if (probe.exhausted === true) {
      await store.setExhausted(context.account.id, task.id, true);
      context.logger.info(`[${context.account.id}] ${task.id}: xong hôm nay - ${probe.reason}`);
      return { ...skip(probe.reason, null), exhausted: true };
    }
    context.logger.info(`[${context.account.id}] ${task.id}: chưa sẵn sàng - ${probe.reason}`);
    return skip(probe.reason, probe.cooldownMs);
  }

  if (context.dryRun) {
    const detail = `sẽ chạy ngay (${probe.reason})`;
    context.logger.info(`[${context.account.id}] ${task.id}: CHẠY THỬ - ${detail}`);
    return skip(detail, probe.cooldownMs);
  }

  let result: TaskResult;
  try {
    result = await task.run(context);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    context.logger.error(`[${context.account.id}] ${task.id}: thất bại - ${detail}`);
    result = {
      taskId: task.id,
      accountId: context.account.id,
      outcome: "failed",
      detail,
      startedAt,
      durationMs: Date.now() - started,
      before: null,
      after: null,
      cooldownMs: null,
    };
  }

  const state = await store.record(context.account.id, task.id, result.outcome);
  context.logger.info(
    `[${context.account.id}] ${task.id}: ${OUTCOME_VI[result.outcome]} - ${result.detail} ` +
      `(${String(state.runsToday)}/${String(limits.dailyLimit)} hôm nay)`,
  );
  return result;
};

/** Outcome labels for the operator-facing log. */
const OUTCOME_VI: Record<TaskResult["outcome"], string> = {
  performed: "đã chạy",
  skipped: "bỏ qua",
  blocked: "bị chặn",
  failed: "thất bại",
};

export const formatDuration = (ms: number): string => {
  if (ms < 1000) return `${String(Math.round(ms))}ms`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes === 0 ? `${String(seconds)}s` : `${String(minutes)}m${String(seconds).padStart(2, "0")}s`;
};

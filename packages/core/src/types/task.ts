import type { Account } from "./account";
import type { BrowserSession } from "./browser";
import type { Logger } from "../logger";

/**
 * A single unattended action run on behalf of one account.
 *
 * Tasks are deliberately small and idempotent-ish: one invocation does one
 * unit of work and reports what happened. Pacing, quotas and retries are the
 * runner's job, not the task's, so a task cannot accidentally loop.
 */
export interface AutomationTask {
  readonly id: string;
  readonly displayName: string;
  /** Shortest sensible gap between runs, in ms. The runner never goes faster. */
  readonly minIntervalMs: number;
  /**
   * Hard ceiling on runs per game-day, as a safety net. The authoritative
   * limit is whatever the game itself reports; this is belt-and-braces.
   */
  readonly dailyLimit: number;

  /**
   * Cheap check for whether running now could do anything. Should not perform
   * the action or change game state.
   */
  probe(context: TaskContext): Promise<TaskProbe>;

  /** Performs exactly one unit of work. */
  run(context: TaskContext): Promise<TaskResult>;
}

export interface TaskContext {
  readonly account: Account;
  readonly session: BrowserSession;
  readonly logger: Logger;
  /** True when the caller only wants to see what would happen. */
  readonly dryRun: boolean;
}

export interface TaskProbe {
  /** Whether a run right now would be useful. */
  readonly ready: boolean;
  /** Human-readable reason, always set - it is what the operator reads. */
  readonly reason: string;
  /** Runs the game says are already used today, when observable. */
  readonly usedToday: number | null;
  /** Daily allowance the game reports, when observable. */
  readonly limitToday: number | null;
  /** Milliseconds until the game would allow the next run, when observable. */
  readonly cooldownMs: number | null;
}

export type TaskOutcome = "performed" | "skipped" | "blocked" | "failed";

export interface TaskResult {
  readonly taskId: string;
  readonly accountId: string;
  readonly outcome: TaskOutcome;
  readonly detail: string;
  readonly startedAt: string;
  readonly durationMs: number;
  /** Observable state before and after, for the run log. */
  readonly before: Record<string, string> | null;
  readonly after: Record<string, string> | null;
  readonly cooldownMs: number | null;
}

/** Per-account, per-task bookkeeping that survives restarts. */
export interface TaskState {
  readonly taskId: string;
  readonly accountId: string;
  /** Local date (YYYY-MM-DD) the counters belong to. */
  readonly day: string;
  readonly runsToday: number;
  /** Any invocation, including ones that did nothing. For reporting only. */
  readonly lastRunAt: string | null;
  /**
   * Last invocation that actually acted. The pacing interval is measured from
   * here, so a skip or a block never imposes a cooldown of its own.
   */
  readonly lastPerformedAt: string | null;
  readonly lastOutcome: TaskOutcome | null;
}

export interface TaskStateStore {
  get(accountId: string, taskId: string): TaskState;
  record(accountId: string, taskId: string, outcome: TaskOutcome): Promise<TaskState>;
}

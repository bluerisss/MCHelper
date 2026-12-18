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
   * True when the operator picks what this task works on. The control panel
   * offers a settings control only for these, and fills it by asking the
   * adapter for the task's choices.
   */
  readonly configurable?: boolean;
  /**
   * Give back anything the task is holding once its loop ends - an open game
   * panel, typically. A task that leaves a full-screen window up would block
   * every other task on that account, including after the operator stops it.
   *
   * Called on every exit, including a stop and an error, so it must tolerate
   * a session that is already gone.
   */
  release?(context: TaskContext): Promise<void>;
  /**
   * Describes the shape of this task's settings for the control panel: which
   * key the ticked choices go under, and whether a numeric limit applies.
   * Only meaningful when `configurable` is true.
   */
  readonly optionsSchema?: {
    readonly choicesKey: string;
    readonly limit?: { readonly key: string; readonly label: string; readonly max: number };
  };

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
  /**
   * Per-account settings for this task, as saved from the control panel.
   *
   * Untyped on purpose: the scheduler stores and forwards these without
   * understanding them, so a task can gain a setting without the scheduler
   * or the account layer changing. Each task validates what it reads.
   */
  readonly options: Readonly<Record<string, unknown>>;
}

/** Per-account, per-task settings that survive restarts. */
export interface TaskOptionsStore {
  get(accountId: string, taskId: string): Readonly<Record<string, unknown>>;
  set(accountId: string, taskId: string, options: Record<string, unknown>): Promise<void>;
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
  /**
   * True when nothing more will become available today, whatever the clock
   * does - the daily allowance is spent, not merely on cooldown.
   *
   * A task's own limit is not always its runner's: the dungeon sweep is
   * capped per dungeon, so its scheduler quota can be nowhere near spent
   * while there is genuinely nothing left to do. Without this the loop would
   * keep waking every few minutes until midnight.
   */
  readonly exhausted?: boolean;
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
  /** Mirrors `TaskProbe.exhausted`, so the runner can stop the loop. */
  readonly exhausted?: boolean;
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
  /**
   * True once the task has reported it is done for the day. Resets with the
   * day alongside the counters, and is cleared when its settings change -
   * ticking another dungeon should make it runnable again.
   */
  readonly exhausted: boolean;
  /**
   * Named sub-counters that reset with the day alongside `runsToday`.
   *
   * A task whose limit is per-item rather than per-run needs these: the pet
   * arena has one allowance, but dungeons are capped individually, and the
   * game shows no counter of its own for them.
   */
  readonly counters: Readonly<Record<string, number>>;
}

export interface TaskStateStore {
  get(accountId: string, taskId: string): TaskState;
  record(accountId: string, taskId: string, outcome: TaskOutcome): Promise<TaskState>;
  /** Increments one named sub-counter. */
  bump(accountId: string, taskId: string, counter: string, by?: number): Promise<TaskState>;
  /** Flags the task as finished for today, or clears that flag. */
  setExhausted(accountId: string, taskId: string, exhausted: boolean): Promise<TaskState>;
}

import { createLogger, type AutomationTask, type Logger, type TaskContext, type TaskResult } from "@gamepilot/core";
import type { FileTaskStateStore } from "./state-store";
import { formatDuration, gate, runTaskOnce, type TaskLimits } from "./task-runner";

export interface TaskLoopOptions {
  readonly task: AutomationTask;
  readonly store: FileTaskStateStore;
  readonly limits: TaskLimits;
  readonly logger?: Logger;
  /** Stop after this many loop passes. `null` means run until quota is spent. */
  readonly maxPasses?: number | null;
  /** Longest nap between passes, in ms. Default 60s. */
  readonly maxSleepMs?: number;
  /** Called after each pass, for status output. */
  readonly onPass?: (results: readonly TaskResult[]) => void;
}

export interface LoopSummary {
  readonly passes: number;
  readonly performed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly results: readonly TaskResult[];
  readonly stoppedBecause: string;
}

/**
 * Runs one task across several accounts until their quotas are spent.
 *
 * The loop sleeps for as long as the *soonest* account needs rather than on a
 * fixed tick, so it is idle almost all the time: with a ten-minute cooldown it
 * wakes roughly six times an hour, not continuously.
 */
export class TaskLoop {
  readonly #options: Required<Omit<TaskLoopOptions, "onPass" | "logger">> & {
    onPass: ((results: readonly TaskResult[]) => void) | null;
    logger: Logger;
  };

  #stopped = false;
  #stopReason = "";
  #sleepTimer: ReturnType<typeof setTimeout> | null = null;
  #wake: (() => void) | null = null;

  public constructor(options: TaskLoopOptions) {
    this.#options = {
      task: options.task,
      store: options.store,
      limits: options.limits,
      logger: options.logger ?? createLogger("loop"),
      maxPasses: options.maxPasses ?? null,
      maxSleepMs: options.maxSleepMs ?? 60_000,
      onPass: options.onPass ?? null,
    };
  }

  /** Asks the loop to finish the current pass and stop. Safe from a signal handler. */
  public stop(reason = "stop requested"): void {
    this.#stopped = true;
    this.#stopReason = reason;
    if (this.#sleepTimer !== null) clearTimeout(this.#sleepTimer);
    this.#wake?.();
  }

  public async run(contexts: readonly TaskContext[]): Promise<LoopSummary> {
    const { task, store, limits, logger, maxPasses, maxSleepMs, onPass } = this.#options;
    const results: TaskResult[] = [];
    let passes = 0;
    let stoppedBecause = "mọi tài khoản đã hết lượt";

    for (;;) {
      if (this.#stopped) {
        stoppedBecause = this.#stopReason;
        break;
      }
      if (maxPasses !== null && passes >= maxPasses) {
        stoppedBecause = `đã chạy đủ ${String(maxPasses)} lượt`;
        break;
      }

      passes += 1;
      const passResults: TaskResult[] = [];
      for (const context of contexts) {
        if (this.#stopped) break;
        passResults.push(await runTaskOnce({ task, context, store, limits }));
      }
      results.push(...passResults);
      onPass?.(passResults);

      if (this.#stopped) {
        stoppedBecause = this.#stopReason;
        break;
      }

      const sleepMs = this.#nextSleepMs(contexts, passResults);
      if (sleepMs === null) break; // Every account is done for the day.

      const capped = Math.min(sleepMs, maxSleepMs);
      logger.info(`Kiểm tra lại sau ${formatDuration(capped)}`);
      await this.#sleep(capped);
    }

    const summary: LoopSummary = {
      passes,
      performed: results.filter((result) => result.outcome === "performed").length,
      skipped: results.filter((result) => result.outcome === "skipped").length,
      failed: results.filter((result) => result.outcome === "failed").length,
      results,
      stoppedBecause,
    };
    logger.info(
      `Kết thúc sau ${String(summary.passes)} lượt: ` +
        `${String(summary.performed)} đã chạy, ${String(summary.skipped)} bỏ qua, ` +
        `${String(summary.failed)} thất bại - ${summary.stoppedBecause}`,
    );
    return summary;
  }

  /**
   * How long to wait before the next pass. `null` means nothing is left to do
   * today, which is the loop's natural exit.
   */
  #nextSleepMs(contexts: readonly TaskContext[], passResults: readonly TaskResult[]): number | null {
    const { store, task, limits } = this.#options;
    let soonest: number | null = null;

    for (const context of contexts) {
      // A task that reported itself finished is done regardless of what the
      // local quota says - its real limit lives somewhere the gate cannot see.
      const reportedDone = passResults.find(
        (result) => result.accountId === context.account.id && result.exhausted === true,
      );
      if (reportedDone !== undefined) continue;

      const decision = gate(store.get(context.account.id, task.id), limits);
      if (decision.allowed) {
        // Something could run now but did not - respect the game's cooldown.
        const reported = passResults.find((result) => result.accountId === context.account.id)?.cooldownMs;
        const wait = reported !== null && reported !== undefined && reported > 0 ? reported : limits.minIntervalMs;
        soonest = soonest === null ? wait : Math.min(soonest, wait);
        continue;
      }
      if (decision.retryInMs !== null) {
        soonest = soonest === null ? decision.retryInMs : Math.min(soonest, decision.retryInMs);
      }
      // retryInMs === null means this account is finished for the day.
    }
    return soonest;
  }

  async #sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      this.#wake = resolve;
      this.#sleepTimer = setTimeout(resolve, ms);
    });
    this.#sleepTimer = null;
    this.#wake = null;
  }
}

import { join } from "node:path";
import { AccountSessionManager } from "@gamepilot/accounts";
import { MagicCampusAdapter, PetArenaTask, type OpponentStrategy } from "@gamepilot/adapter-magic-campus";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import { FileTaskStateStore, TaskLoop, formatDuration, resolveLimits } from "@gamepilot/scheduler";
import {
  createLogger,
  ensureArtifactDirs,
  fileTimestamp,
  resolveFromWorkspace,
  writeJson,
  type Account,
  type AutomationTask,
  type GamePilotConfig,
  type Logger,
  type TaskContext,
} from "@gamepilot/core";
import { openAccountStore } from "./run-accounts";

export interface FarmRunOptions {
  readonly taskId: string;
  readonly accounts: readonly string[];
  readonly concurrency: number;
  readonly dryRun: boolean;
  /** Stop after this many loop passes. `null` runs until quota is spent. */
  readonly maxPasses: number | null;
  /** Lower the daily ceiling below the task's own. Never raises it. */
  readonly dailyLimit?: number;
  /** Lengthen the gap between runs. Never shortens it. */
  readonly intervalMs?: number;
  readonly strategy: OpponentStrategy;
}

/**
 * Unattended task running across several accounts.
 *
 * Every account keeps its own browser context open for the duration, so the
 * loop never re-authenticates on a schedule; it just wakes when a cooldown
 * expires. Ctrl-C finishes the pass in flight and shuts the browser down
 * cleanly rather than abandoning sessions.
 */
export const runFarm = async (
  config: GamePilotConfig,
  options: FarmRunOptions,
  logger: Logger = createLogger("farm"),
): Promise<void> => {
  const adapter = new MagicCampusAdapter({ portalUrl: config.gameUrl, clientUrl: config.gameClientUrl });
  const store = openAccountStore(config, adapter.metadata.id);

  const task = buildTask(options, adapter);
  if (task === null) {
    logger.error(`Unknown task "${options.taskId}". Available: pet-arena.`);
    return;
  }

  let selected: readonly Account[];
  try {
    selected = store.select(options.accounts);
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    return;
  }
  if (selected.length === 0) {
    logger.warn("No enabled accounts to run.");
    return;
  }

  const limits = resolveLimits(task, {
    ...(options.dailyLimit !== undefined ? { dailyLimit: options.dailyLimit } : {}),
    ...(options.intervalMs !== undefined ? { minIntervalMs: options.intervalMs } : {}),
  });

  const stateStore = new FileTaskStateStore(
    join(resolveFromWorkspace(config.runtime.storageStateDir ?? ".gamepilot"), "..", "tasks.json"),
  );
  await stateStore.load();

  const layout = await ensureArtifactDirs(config.runtime.artifactsDir);
  const runtime = new PlaywrightBrowserRuntime(config.runtime, logger);
  await runtime.launch();
  const manager = new AccountSessionManager({
    runtime,
    authenticator: adapter,
    store,
    logger,
    concurrency: options.concurrency,
  });

  logger.info(
    `Task "${task.id}" - up to ${String(limits.dailyLimit)}/day per account, ` +
      `at least ${formatDuration(limits.minIntervalMs)} apart${options.dryRun ? " (DRY RUN)" : ""}`,
  );

  const loop = new TaskLoop({
    task,
    store: stateStore,
    limits,
    logger,
    maxPasses: options.maxPasses,
    // Wake at least every two minutes so a stop request is acted on promptly.
    maxSleepMs: 120_000,
  });

  const onSignal = (): void => {
    logger.warn("Stop requested - finishing the current pass, then shutting down.");
    loop.stop("interrupted by operator");
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const sessions = await manager.openMany(selected);
    const contexts: TaskContext[] = sessions
      .filter((entry) => entry.state === "ready")
      .map((entry) => ({
        account: entry.account,
        session: entry.session,
        logger,
        dryRun: options.dryRun,
        options: {},
      }));

    if (contexts.length === 0) {
      logger.error("No account reached a usable state; nothing to run.");
      return;
    }
    logger.info(`Running for ${String(contexts.length)}/${String(selected.length)} account(s).`);

    const summary = await loop.run(contexts);

    const path = await writeJson(join(layout.metadata, `farm__${task.id}__${fileTimestamp()}.json`), {
      runAt: new Date().toISOString(),
      taskId: task.id,
      dryRun: options.dryRun,
      limits,
      strategy: options.strategy,
      accounts: contexts.map((context) => context.account.id),
      summary: {
        passes: summary.passes,
        performed: summary.performed,
        skipped: summary.skipped,
        failed: summary.failed,
        stoppedBecause: summary.stoppedBecause,
      },
      results: summary.results,
    });
    logger.info(`Run log: ${path}`);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await manager.closeAll();
    await runtime.close();
  }
};

const buildTask = (options: FarmRunOptions, adapter: MagicCampusAdapter): AutomationTask | null => {
  switch (options.taskId) {
    case "pet-arena":
      return new PetArenaTask({ adapter, strategy: options.strategy });
    default:
      return null;
  }
};

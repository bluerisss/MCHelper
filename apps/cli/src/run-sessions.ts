import { join } from "node:path";
import { AccountSessionManager, summariseSessions, type ManagedAccountSession } from "@gamepilot/accounts";
import { MagicCampusAdapter, type HudSnapshot } from "@gamepilot/adapter-magic-campus";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import {
  createLogger,
  ensureArtifactDirs,
  fileTimestamp,
  writeJson,
  type Account,
  type GamePilotConfig,
  type Logger,
} from "@gamepilot/core";
import { openAccountStore } from "./run-accounts";

export interface SessionRunOptions {
  /** Account ids, or `["all"]` for every enabled account. */
  readonly accounts: readonly string[];
  readonly concurrency: number;
  /** Go all the way into the world view and read the HUD. */
  readonly enterWorld: boolean;
  /** Close blocking modal windows after entering. */
  readonly dismissModals: boolean;
  readonly screenshot: boolean;
}

export interface AccountReport {
  readonly accountId: string;
  readonly label: string;
  readonly state: ManagedAccountSession["state"];
  readonly reusedSession: boolean;
  readonly openDurationMs: number;
  readonly error: string | null;
  readonly hud: HudSnapshot | null;
  readonly dismissedWindows: readonly string[];
  readonly screenshot: string | null;
}

/**
 * Signs in a set of accounts at once and reports what each one sees.
 *
 * This is the Phase 2 workhorse: every account gets its own browser context,
 * so there is no shared cookie jar and no cross-talk, and a failure on one
 * account never stops the others.
 */
export const runSessions = async (
  config: GamePilotConfig,
  options: SessionRunOptions,
  logger: Logger = createLogger("sessions"),
): Promise<readonly AccountReport[]> => {
  const adapter = new MagicCampusAdapter({ portalUrl: config.gameUrl, clientUrl: config.gameClientUrl });
  const store = openAccountStore(config, adapter.metadata.id);

  let selected: readonly Account[];
  try {
    selected = store.select(options.accounts);
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    return [];
  }
  if (selected.length === 0) {
    logger.warn("No enabled accounts to run.");
    return [];
  }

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

  const reports: AccountReport[] = [];
  try {
    logger.info(
      `Opening ${String(selected.length)} account(s) with concurrency ${String(options.concurrency)}: ` +
        selected.map((account) => account.id).join(", "),
    );
    const sessions = await manager.openMany(selected);

    for (const entry of sessions) {
      reports.push(await inspectAccount(adapter, entry, options, layout.screenshots, logger));
    }

    const counts = summariseSessions(sessions);
    logger.info(`Done: ${String(counts.ready)} ready, ${String(counts.failed)} failed.`);

    const path = await writeJson(join(layout.metadata, `sessions__${fileTimestamp()}.json`), {
      runAt: new Date().toISOString(),
      gameId: adapter.metadata.id,
      concurrency: options.concurrency,
      reports,
    });
    logger.info(`Report: ${path}`);
    return reports;
  } finally {
    await manager.closeAll();
    await runtime.close();
  }
};

const inspectAccount = async (
  adapter: MagicCampusAdapter,
  entry: ManagedAccountSession,
  options: SessionRunOptions,
  screenshotDir: string,
  logger: Logger,
): Promise<AccountReport> => {
  const base = {
    accountId: entry.account.id,
    label: entry.account.label,
    state: entry.state,
    reusedSession: entry.auth?.reusedSession ?? false,
    openDurationMs: entry.openDurationMs,
    error: entry.error,
  };

  if (entry.state !== "ready" || !options.enterWorld) {
    return { ...base, hud: null, dismissedWindows: [], screenshot: null };
  }

  try {
    const inWorld = await adapter.ensureWorld(entry.session);
    if (!inWorld) {
      logger.warn(`[${entry.account.id}] signed in but could not enter the world (no character?)`);
      return { ...base, hud: null, dismissedWindows: [], screenshot: null };
    }

    const dismissed = options.dismissModals ? await adapter.dismissModals(entry.session) : [];
    if (dismissed.length > 0) logger.info(`[${entry.account.id}] closed window(s): ${dismissed.join(", ")}`);

    const hud = await adapter.readHud(entry.session);
    logger.info(
      `[${entry.account.id}] ${hud.character?.name ?? "?"} LV${String(hud.character?.level ?? "?")} ` +
        `@ ${hud.location?.map ?? "?"} (${String(hud.location?.x ?? "?")},${String(hud.location?.y ?? "?")}) ` +
        `pet=${hud.pet?.name ?? "none"} auto=${hud.autoState} windows=${String(hud.openWindows.length)}`,
    );

    let screenshot: string | null = null;
    if (options.screenshot) {
      const shot = await entry.session.screenshot({ name: `account-${entry.account.id}`, kind: "viewport" });
      screenshot = shot.path;
    }
    void screenshotDir;

    return { ...base, hud, dismissedWindows: dismissed, screenshot };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`[${entry.account.id}] inspection failed: ${message}`);
    return { ...base, error: message, hud: null, dismissedWindows: [], screenshot: null };
  }
};

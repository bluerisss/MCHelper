import { join } from "node:path";
import { AccountSessionManager } from "@gamepilot/accounts";
import { MagicCampusAdapter } from "@gamepilot/adapter-magic-campus";
import { PlaywrightBrowserRuntime, availableKeys } from "@gamepilot/browser-runtime";
import {
  createLogger,
  ensureArtifactDirs,
  fileTimestamp,
  writeJson,
  type GamePilotConfig,
  type Logger,
} from "@gamepilot/core";
import { openAccountStore } from "./run-accounts";

export interface HudRunOptions {
  readonly accountId: string;
  readonly dismissModals: boolean;
}

/**
 * Resolves the full HUD catalogue for one account and reports which entries
 * are actually usable right now.
 *
 * This is how level-dependent UI is handled in practice: the catalogue is one
 * fixed list, and the answer to "can this character do X" is read off the live
 * page instead of being guessed from a level number.
 */
export const runHud = async (
  config: GamePilotConfig,
  options: HudRunOptions,
  logger: Logger = createLogger("hud"),
): Promise<void> => {
  const adapter = new MagicCampusAdapter({ portalUrl: config.gameUrl, clientUrl: config.gameClientUrl });
  const store = openAccountStore(config, adapter.metadata.id);
  const account = store.get(options.accountId);
  if (account === null) {
    logger.error(`Unknown account "${options.accountId}". Run \`pnpm accounts\` to list them.`);
    return;
  }

  const layout = await ensureArtifactDirs(config.runtime.artifactsDir);
  const runtime = new PlaywrightBrowserRuntime(config.runtime, logger);
  await runtime.launch();
  const manager = new AccountSessionManager({ runtime, authenticator: adapter, store, logger, concurrency: 1 });

  try {
    const entry = await manager.open(account);
    if (entry.state !== "ready") {
      logger.error(`Could not sign in: ${entry.error ?? "unknown reason"}`);
      return;
    }
    if (!(await adapter.ensureWorld(entry.session))) {
      logger.error("Signed in but could not enter the world view.");
      return;
    }
    if (options.dismissModals) {
      const dismissed = await adapter.dismissModals(entry.session);
      if (dismissed.length > 0) logger.info(`Closed window(s): ${dismissed.join(", ")}`);
    }

    const [hud, elements] = await Promise.all([adapter.readHud(entry.session), adapter.inspectHud(entry.session)]);
    const usable = availableKeys(elements);

    logger.info(`Character: ${hud.character?.name ?? "?"} LV${String(hud.character?.level ?? "?")}`);
    logger.info(`Location:  ${hud.location?.map ?? "?"} (${String(hud.location?.x)}, ${String(hud.location?.y)})`);
    logger.info(`Pet:       ${hud.pet === null ? "none" : `${hud.pet.name} LV${String(hud.pet.level)}`}`);
    logger.info(`Auto:      ${hud.autoState}`);
    logger.info(`Actions:   ${hud.actionLabels.join(", ") || "(none)"}`);
    logger.info(`Activities:${hud.activityLabels.length > 0 ? ` ${hud.activityLabels.join(", ")}` : " (none)"}`);
    logger.info("");
    logger.info(`HUD catalogue: ${String(usable.length)}/${String(elements.length)} entries usable right now`);

    const width = Math.max(...elements.map((element) => element.key.length));
    for (const element of elements) {
      const status = !element.exists
        ? "absent"
        : !element.visible
          ? "hidden"
          : !element.interactive
            ? "no-pointer"
            : !element.hitTestPasses
              ? `covered by ${element.coveredBy ?? "?"}`
              : "usable";
      logger.info(`  ${element.key.padEnd(width)}  ${status}${element.text === "" ? "" : `  "${element.text.slice(0, 40)}"`}`);
    }

    const path = await writeJson(join(layout.metadata, `hud__${account.id}__${fileTimestamp()}.json`), {
      accountId: account.id,
      readAt: new Date().toISOString(),
      hud,
      catalogue: elements,
      usableKeys: usable,
    });
    logger.info(`Report: ${path}`);
  } finally {
    await manager.closeAll();
    await runtime.close();
  }
};

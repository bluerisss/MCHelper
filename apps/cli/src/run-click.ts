import { join } from "node:path";
import {
  createLogger,
  ensureArtifactDirs,
  fileTimestamp,
  rectCenter,
  writeJson,
  type GamePilotConfig,
  type Logger,
  type Point,
} from "@gamepilot/core";
import { PlaywrightBrowserRuntime, executeClick, planClick } from "@gamepilot/browser-runtime";
import { MagicCampusAdapter } from "@gamepilot/adapter-magic-campus";

export interface ClickRunOptions {
  /** Explicit coordinate. When omitted, the centre of the detected game area is used. */
  readonly point?: Point;
  /** Restrict the point to the detected game area. Default true. */
  readonly requireGameArea: boolean;
  /**
   * Actually perform the click. Default false - the command is a dry run that
   * only visualises where the click would land.
   */
  readonly execute: boolean;
  /** Who authorised a real click. Required when `execute` is true. */
  readonly authorizedBy?: string;
  readonly anonymous: boolean;
  readonly label: string;
  /** Enter the world view before planning, when a character is available. */
  readonly enterWorld: boolean;
}

export const runClick = async (
  config: GamePilotConfig,
  options: ClickRunOptions,
  logger: Logger = createLogger("click"),
): Promise<void> => {
  const layout = await ensureArtifactDirs(config.runtime.artifactsDir);
  const runtime = new PlaywrightBrowserRuntime(config.runtime, logger);
  const adapter = new MagicCampusAdapter({ portalUrl: config.gameUrl, clientUrl: config.gameClientUrl });

  await runtime.launch();
  const session = await runtime.createSession();

  try {
    await adapter.open(session);
    if (!options.anonymous && config.credentials !== null) {
      const login = await adapter.login(session, config.credentials);
      logger.info(`Login: ${login.success ? "authenticated" : "not authenticated"}`);
    }
    let observation = await adapter.openClient(session);
    if (options.enterWorld) {
      const world = await adapter.enterWorld(session);
      if (world === null) logger.warn("Could not enter the world view; planning against the entry screen.");
      else observation = world;
    }

    if (observation.gameArea === null) {
      logger.error("No game area detected - refusing to plan a click without a target.");
      return;
    }
    logger.info(
      `Game area: ${String(Math.round(observation.gameArea.width))}x${String(
        Math.round(observation.gameArea.height),
      )} at (${String(Math.round(observation.gameArea.x))}, ${String(Math.round(observation.gameArea.y))})`,
    );
    if (observation.overlays.length > 0) {
      logger.warn(
        `${String(observation.overlays.length)} overlay(s) may intercept this click: ` +
          observation.overlays.map((overlay) => overlay.selector).join(", "),
      );
    }

    const point = options.point ?? rectCenter(observation.gameArea);
    const plan = await planClick(session, {
      point,
      label: options.label,
      ...(options.requireGameArea ? { target: observation.gameArea } : {}),
    });

    logger.info(`Plan ${plan.id}: point (${String(point.x)}, ${String(point.y)})`);
    logger.info(
      plan.hitTarget === null
        ? "Hit test: nothing at that coordinate."
        : `Hit test: <${plan.hitTarget.tagName}${plan.hitTarget.id === null ? "" : `#${plan.hitTarget.id}`}` +
          `${plan.hitTarget.className === null ? "" : `.${plan.hitTarget.className.split(/\s+/).join(".")}`}>` +
          `${plan.hitTarget.isCanvas ? " (the canvas stage)" : " (HTML UI element)"}` +
          `${plan.hitTarget.textSample === "" ? "" : ` text="${plan.hitTarget.textSample}"`}`,
    );
    logger.info(`Validation: ${plan.validation.ok ? "ok" : `REJECTED - ${plan.validation.message}`}`);
    logger.info(`Before screenshot:  ${plan.before.path}`);
    logger.info(`Dry-run preview:    ${plan.preview.path}`);

    const record: Record<string, unknown> = {
      plan: {
        id: plan.id,
        label: plan.label,
        point: plan.point,
        viewport: plan.viewport,
        allowed: plan.allowed,
        validation: plan.validation,
        hitTarget: plan.hitTarget,
        target: observation.gameArea,
        before: plan.before.path,
        preview: plan.preview.path,
        signatureBefore: plan.signatureBefore,
        createdAt: plan.createdAt,
      },
      executed: false,
    };

    if (!options.execute) {
      logger.info("Dry run complete. No click was performed. Re-run with --execute --authorized-by=<name> to click.");
    } else if (options.authorizedBy === undefined || options.authorizedBy.trim() === "") {
      logger.error("--execute requires --authorized-by=<name>. No click was performed.");
    } else {
      logger.warn(`Executing ONE click, authorised by "${options.authorizedBy}".`);
      const outcome = await executeClick(session, plan, { confirmed: true, authorizedBy: options.authorizedBy });
      record["executed"] = true;
      record["outcome"] = {
        executedAt: outcome.executedAt,
        after: outcome.after.path,
        signatureAfter: outcome.signatureAfter,
        changes: outcome.changes,
        changed: outcome.changed,
        authorizedBy: options.authorizedBy,
      };
      logger.info(`After screenshot:   ${outcome.after.path}`);
      logger.info(outcome.changed ? `Observed changes: ${outcome.changes.join("; ")}` : "No observable page change.");
    }

    const path = await writeJson(join(layout.metadata, `click__${options.label}__${fileTimestamp()}.json`), record);
    logger.info(`Click record: ${path}`);
  } finally {
    await runtime.close();
  }
};

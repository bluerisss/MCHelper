import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import {
  createLogger,
  ensureArtifactDirs,
  fileTimestamp,
  writeJson,
  type DiscoveryResult,
  type GameObservation,
  type GamePilotConfig,
  type Logger,
  type ScreenshotResult,
} from "@gamepilot/core";
import { PlaywrightBrowserRuntime, probeEnvironment } from "@gamepilot/browser-runtime";
import { MagicCampusAdapter } from "@gamepilot/adapter-magic-campus";
import { renderDiscoveryReport } from "./report";

export interface DiscoveryRunOptions {
  /** Skip the login step even when credentials are configured. */
  readonly anonymous: boolean;
  /** Skip navigating to the game client; portal only. */
  readonly portalOnly: boolean;
  /** Stop at the client's entry screen instead of entering the world view. */
  readonly skipWorld: boolean;
}

export interface DiscoveryRunArtifacts {
  readonly result: DiscoveryResult;
  readonly metadataPath: string;
  readonly reportPath: string;
}

/**
 * Phase 1 discovery run.
 *
 * Portal is always observed anonymously first, so the public surface is
 * recorded independently of any account. Authentication and the client view are
 * added only when credentials are configured and not suppressed.
 */
export const runDiscovery = async (
  config: GamePilotConfig,
  options: DiscoveryRunOptions,
  logger: Logger = createLogger("discovery"),
): Promise<DiscoveryRunArtifacts> => {
  const layout = await ensureArtifactDirs(config.runtime.artifactsDir);
  const runtime = new PlaywrightBrowserRuntime(config.runtime, logger);
  const adapter = new MagicCampusAdapter({
    portalUrl: config.gameUrl,
    clientUrl: config.gameClientUrl,
  });

  const observations: GameObservation[] = [];
  const screenshots: ScreenshotResult[] = [];
  let authenticated = false;

  await runtime.launch();
  const session = await runtime.createSession();

  try {
    logger.info(`Opening portal: ${adapter.metadata.url}`);
    const navigation = await session.navigate(adapter.metadata.url, "networkidle");
    await session.wait(1500);

    const environment = await probeEnvironment(session);
    const portalAnonymous = await adapter.observe(session);
    observations.push(portalAnonymous);
    screenshots.push(...(await adapter.captureViews(session, "01-portal-anonymous")));

    const shouldLogin = !options.anonymous && config.credentials !== null;
    if (shouldLogin && config.credentials !== null) {
      logger.info(`Signing in as ${maskUsername(config.credentials.username)}`);
      const login = await adapter.login(session, config.credentials);
      authenticated = login.success;
      logger.info(`Login result: ${login.success ? "authenticated" : `failed (${login.notice ?? "no message"})`}`);
      if (login.success) {
        const portalAuthenticated = await adapter.observe(session);
        observations.push(withNote(portalAuthenticated, "Portal observed with an authenticated session."));
        screenshots.push(...(await adapter.captureViews(session, "02-portal-authenticated")));
      }
    } else {
      logger.info("Running anonymously (no credentials configured or --anonymous given).");
    }

    if (!options.portalOnly) {
      logger.info(`Opening game client: ${adapter.clientUrl}`);
      try {
        const client = await adapter.openClient(session);
        observations.push(
          withNote(
            client,
            authenticated
              ? "Game client observed with an authenticated session."
              : "Game client observed without authentication.",
          ),
        );
        screenshots.push(...(await adapter.captureViews(session, "03-game-client")));

        if (!options.skipWorld) {
          const world = await adapter.enterWorld(session);
          if (world === null) {
            logger.info("No world entry point available (no character on this account/server).");
          } else {
            logger.info("Entered the world view.");
            observations.push(withNote(world, "World view observed with an authenticated session."));
            screenshots.push(...(await adapter.captureViews(session, "04-game-world")));
          }
        }
      } catch (error) {
        logger.warn(`Game client could not be observed: ${String(error)}`);
        observations.push(clientFailureObservation(adapter.clientUrl, String(error)));
      }
    }

    // The last canvas-bearing observation is the deepest view reached.
    const primary =
      [...observations].reverse().find((observation) => observation.canvases.length > 0) ?? observations[0];
    if (primary === undefined) throw new Error("Discovery produced no observations.");

    const result: DiscoveryResult = {
      gamePilotPhase: 1,
      url: navigation.finalUrl,
      title: primary.title,
      viewport: primary.viewport,
      canvases: primary.canvases,
      iframeCount: primary.iframes.length,
      discoveredAt: new Date().toISOString(),
      navigation: {
        requestedUrl: navigation.requestedUrl,
        finalUrl: navigation.finalUrl,
        redirected: navigation.redirected,
        httpStatus: navigation.httpStatus,
        durationMs: navigation.durationMs,
      },
      environment,
      observations,
      screenshots,
      authenticated,
    };

    const stamp = fileTimestamp();
    const metadataPath = await writeJson(join(layout.metadata, `discovery__${stamp}.json`), result);
    await writeJson(join(layout.metadata, "discovery.json"), result);

    const reportPath = join(layout.reports, "discovery-report.md");
    const report = renderDiscoveryReport(result);
    await writeFile(reportPath, report, "utf8");
    await writeFile(join(layout.reports, `discovery-report__${stamp}.md`), report, "utf8");

    logger.info(`Metadata: ${metadataPath}`);
    logger.info(`Report:   ${reportPath}`);
    return { result, metadataPath, reportPath };
  } finally {
    await runtime.close();
  }
};

/** Keeps account identity out of logs while staying useful for debugging. */
const maskUsername = (username: string): string =>
  username.length <= 2 ? "**" : `${username.slice(0, 2)}${"*".repeat(Math.max(0, username.length - 2))}`;

const withNote = (observation: GameObservation, note: string): GameObservation => ({
  ...observation,
  notes: [...observation.notes, note],
});

const clientFailureObservation = (url: string, reason: string): GameObservation => ({
  gameId: "magic-campus",
  observedAt: new Date().toISOString(),
  url,
  title: "",
  viewport: { width: 0, height: 0, devicePixelRatio: 0 },
  loadState: "error",
  renderingTechnology: "unknown",
  canvases: [],
  iframes: [],
  gameArea: null,
  overlays: [],
  diagnostics: { console: [], pageErrors: [], failedRequests: [] },
  notes: [`Client view unavailable: ${reason}`],
});

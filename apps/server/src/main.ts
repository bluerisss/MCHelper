import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAccounts } from "@gamepilot/accounts";
import {
  DailyDungeonTask,
  MagicCampusAdapter,
  ManorTask,
  PetArenaTask,
  SecretRealmTask,
  type OpponentStrategy,
} from "@gamepilot/adapter-magic-campus";
import { Orchestrator } from "@gamepilot/control";
import { ConfigError, createLogger, loadConfig, loadDotEnv, resolveFromWorkspace } from "@gamepilot/core";
import { FileTaskOptionsStore, FileTaskStateStore } from "@gamepilot/scheduler";
import { startControlServer } from "./server";

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

const parseFlags = (argv: readonly string[]): ReadonlyMap<string, string> => {
  const flags = new Map<string, string>();
  for (const token of argv) {
    if (!token.startsWith("--")) continue;
    const body = token.slice(2);
    const eq = body.indexOf("=");
    if (eq === -1) flags.set(body, "true");
    else flags.set(body.slice(0, eq), body.slice(eq + 1));
  }
  return flags;
};

const main = async (): Promise<void> => {
  const flags = parseFlags(process.argv.slice(2));
  loadDotEnv();
  const config = loadConfig();
  const logger = createLogger("control");

  // Sessions sign in headless and tasks run there; a window is opened only
  // when the operator asks for one. `--no-display` is for a host that has
  // none, where "show this session" can never work.
  const neverReveal = flags.has("no-display") || flags.has("headless");

  const adapter = new MagicCampusAdapter({ portalUrl: config.gameUrl, clientUrl: config.gameClientUrl });
  const store = loadAccounts({
    gameId: adapter.metadata.id,
    path: config.accountsFile,
    fallback:
      config.credentials === null
        ? null
        : { username: config.credentials.username, password: config.credentials.password },
  });

  if (store.list().length === 0) {
    logger.warn("No accounts configured. Copy accounts.example.json to accounts.json and add yours.");
  }

  const strategy = (flags.get("strategy") ?? "lowest-rank") as OpponentStrategy;
  // One store instance, shared: the dungeon task counts its own per-dungeon
  // quota through it, and two instances on one file would clobber each other.
  const stateRoot = resolveFromWorkspace(".gamepilot");
  const sharedState = new FileTaskStateStore(join(stateRoot, "tasks.json"));
  const taskOptions = new FileTaskOptionsStore(join(stateRoot, "task-options.json"));

  const orchestrator = new Orchestrator({
    gameId: adapter.metadata.id,
    store,
    adapter,
    tasks: [
      new PetArenaTask({ adapter, strategy }),
      new DailyDungeonTask({ adapter, stateStore: sharedState }),
      new ManorTask({ adapter }),
      new SecretRealmTask({ adapter }),
    ],
    runtimeOptions: config.runtime,
    neverReveal,
    backgroundScale: config.backgroundScale,
    revealScale: config.revealScale,
    taskState: sharedState,
    taskOptions,
    logger,
  });
  await orchestrator.init();

  const port = Number(flags.get("port") ?? process.env["GAMEPILOT_UI_PORT"] ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ConfigError(`--port must be a valid port number, got "${String(port)}".`);
  }

  const server = await startControlServer({ orchestrator, publicDir: PUBLIC_DIR, port });
  logger.info(`Control panel: ${server.url}`);
  logger.info(
    neverReveal
      ? "Running without a display: sessions stay in the background and cannot be shown."
      : 'Sessions run in the background. Use "Hiện phiên" to open a window for one.',
  );
  if (config.revealScale < 1) {
    logger.info(
      `A revealed window opens at ${String(Math.round(config.revealScale * 100))}% of the configured viewport.`,
    );
  }
  if (config.backgroundScale < 1) {
    logger.info(
      `Background sessions render at ${String(config.backgroundScale)}x to save CPU; ` +
        "a revealed window renders at full scale.",
    );
  }

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Shutting down…");
    void (async () => {
      await server.close();
      await orchestrator.shutdown();
      process.exit(0);
    })();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

main().catch((error: unknown) => {
  const logger = createLogger("control");
  logger.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

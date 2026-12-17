import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadAccounts } from "@gamepilot/accounts";
import { MagicCampusAdapter, PetArenaTask, type OpponentStrategy } from "@gamepilot/adapter-magic-campus";
import { Orchestrator } from "@gamepilot/control";
import { ConfigError, createLogger, loadConfig, loadDotEnv, resolveFromWorkspace } from "@gamepilot/core";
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

  // A control panel exists so the operator can watch and take over, which only
  // works with a real window. Headless stays available for a server box.
  const headless = flags.has("headless") ? true : false;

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
  const orchestrator = new Orchestrator({
    gameId: adapter.metadata.id,
    store,
    adapter,
    tasks: [new PetArenaTask({ adapter, strategy })],
    runtimeOptions: { ...config.runtime, headless },
    taskStatePath: join(resolveFromWorkspace(".gamepilot"), "tasks.json"),
    logger,
  });
  await orchestrator.init();

  const port = Number(flags.get("port") ?? process.env["GAMEPILOT_UI_PORT"] ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ConfigError(`--port must be a valid port number, got "${String(port)}".`);
  }

  const server = await startControlServer({ orchestrator, publicDir: PUBLIC_DIR, port });
  logger.info(`Control panel: ${server.url}`);
  logger.info(headless ? "Browser runs headless - you will not see the game windows." : "Browser runs headed - each account opens its own window.");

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

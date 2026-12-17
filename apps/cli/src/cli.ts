import { ConfigError, createLogger, loadConfig, loadDotEnv } from "@gamepilot/core";
import { MagicCampusAdapter } from "@gamepilot/adapter-magic-campus";
import { runDiscovery } from "./run-discovery";
import { runClick } from "./run-click";
import { openAccountStore, printAccounts } from "./run-accounts";
import { runSessions } from "./run-sessions";
import { runHud } from "./run-hud";
import { runFarm } from "./run-farm";

const USAGE = `GamePilot CLI

Usage:
  pnpm accounts
  pnpm login    [--accounts=a,b|all]
  pnpm status   [--accounts=a,b|all] [options]
  pnpm hud      --account=<id> [options]
  pnpm farm     --task=pet-arena [--accounts=a,b|all] [options]
  pnpm discover [options]
  pnpm click    [options]

Commands:
  accounts    List the configured account registry. No browser is launched.
  login       Sign in to the selected accounts and persist their sessions.
  status      Sign in, enter the world, and report each account's HUD state.
  hud         Resolve the full HUD catalogue for one account.
  farm        Run an unattended task across accounts until its quota is spent.
  discover    Open the configured game, inspect it, and write artifacts.
  click       Plan a single click. Dry run unless --execute is given.

farm options:
  --task=<id>           Task to run. Currently: pet-arena.
  --dry-run             Report what would happen without acting.
  --passes=N            Stop after N loop passes. Default: run until quota is spent.
  --daily-limit=N       Lower the per-day ceiling (never raises it).
  --interval=<min>      Lengthen the gap between runs, in minutes (never shortens it).
  --strategy=<s>        Opponent choice: lowest-rank (default), lowest-win-rate, highest-rank.

Account options:
  --accounts=a,b|all    Which accounts to run. Default: all enabled.
  --account=<id>        A single account (hud).
  --concurrency=N       How many accounts to sign in at once. Default 3.
  --no-world            Stop after sign-in; do not enter the world view.
  --dismiss-modals      Close blocking modal windows after entering the world.
  --no-screenshot       Skip the per-account screenshot.

Common options:
  --headed              Run Chromium with a visible window.
  --anonymous           Ignore configured credentials.
  --viewport=WxH        Override the viewport, e.g. --viewport=1280x720.

discover options:
  --portal-only         Do not navigate to the game client.
  --skip-world          Stop at the client entry screen; do not enter the world.

click options:
  --x=N --y=N           Coordinate to click, in CSS pixels. Defaults to the
                        centre of the detected game area.
  --anywhere            Allow a point outside the detected game area.
  --enter-world         Enter the world view first (needs an existing character).
  --label=NAME          Artifact name prefix. Default: "click-test".
  --execute             Perform exactly one real click (requires the flag below).
  --authorized-by=NAME  Record who authorised that single click.

Configuration comes from .env / environment variables (see .env.example) and
the account registry in accounts.json (see accounts.example.json).
`;

interface ParsedArgs {
  readonly command: string;
  readonly flags: ReadonlyMap<string, string>;
}

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const [command = "", ...rest] = argv;
  const flags = new Map<string, string>();
  for (const token of rest) {
    if (!token.startsWith("--")) continue;
    const body = token.slice(2);
    const eq = body.indexOf("=");
    if (eq === -1) flags.set(body, "true");
    else flags.set(body.slice(0, eq), body.slice(eq + 1));
  }
  return { command, flags };
};

const parseViewport = (value: string | undefined): { width: number; height: number } | null => {
  if (value === undefined) return null;
  const match = /^(\d+)x(\d+)$/.exec(value.trim());
  if (match === null) throw new ConfigError(`--viewport must look like 1280x720, got "${value}".`);
  return { width: Number(match[1]), height: Number(match[2]) };
};

const parseAccountSelector = (flags: ReadonlyMap<string, string>): readonly string[] => {
  const raw = flags.get("accounts") ?? flags.get("account");
  if (raw === undefined || raw.trim() === "") return ["all"];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
};

const parsePositiveInt = (flags: ReadonlyMap<string, string>, key: string, fallback: number): number => {
  const raw = flags.get(key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new ConfigError(`--${key} must be a positive integer.`);
  return value;
};

const parseCoordinate = (flags: ReadonlyMap<string, string>): { x: number; y: number } | undefined => {
  const rawX = flags.get("x");
  const rawY = flags.get("y");
  if (rawX === undefined && rawY === undefined) return undefined;
  if (rawX === undefined || rawY === undefined) throw new ConfigError("--x and --y must be given together.");
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ConfigError("--x and --y must be numbers.");
  return { x, y };
};

const main = async (): Promise<number> => {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "" || command === "help" || flags.has("help")) {
    process.stdout.write(USAGE);
    return command === "" ? 1 : 0;
  }

  loadDotEnv();
  const base = loadConfig();
  const viewport = parseViewport(flags.get("viewport"));
  const anonymous = flags.has("anonymous");

  const config = {
    ...base,
    runtime: {
      ...base.runtime,
      headless: flags.has("headed") ? false : base.runtime.headless,
      ...(viewport !== null ? { viewport } : {}),
    },
    credentials: anonymous ? null : base.credentials,
  };

  const defaultConcurrency = parsePositiveInt(
    new Map(process.env["GAMEPILOT_CONCURRENCY"] === undefined ? [] : [["c", process.env["GAMEPILOT_CONCURRENCY"]]]),
    "c",
    3,
  );
  const logger = createLogger("gamepilot");

  switch (command) {
    case "accounts": {
      const adapter = new MagicCampusAdapter({ portalUrl: config.gameUrl, clientUrl: config.gameClientUrl });
      printAccounts(openAccountStore(config, adapter.metadata.id), logger);
      return 0;
    }
    case "login":
      await runSessions(
        config,
        {
          accounts: parseAccountSelector(flags),
          concurrency: parsePositiveInt(flags, "concurrency", defaultConcurrency),
          enterWorld: false,
          dismissModals: false,
          screenshot: false,
        },
        logger,
      );
      return 0;
    case "status":
      await runSessions(
        config,
        {
          accounts: parseAccountSelector(flags),
          concurrency: parsePositiveInt(flags, "concurrency", defaultConcurrency),
          enterWorld: !flags.has("no-world"),
          dismissModals: flags.has("dismiss-modals"),
          screenshot: !flags.has("no-screenshot"),
        },
        logger,
      );
      return 0;
    case "hud": {
      const [accountId] = parseAccountSelector(flags);
      if (accountId === undefined || accountId === "all") {
        process.stderr.write("hud requires --account=<id>. Run `pnpm accounts` to list them.\n");
        return 1;
      }
      await runHud(config, { accountId, dismissModals: flags.has("dismiss-modals") }, logger);
      return 0;
    }
    case "farm": {
      const strategy = flags.get("strategy") ?? "lowest-rank";
      if (!["lowest-win-rate", "highest-rank", "lowest-rank"].includes(strategy)) {
        throw new ConfigError(`--strategy must be lowest-win-rate, highest-rank or lowest-rank.`);
      }
      const intervalMinutes = flags.get("interval");
      await runFarm(
        config,
        {
          taskId: flags.get("task") ?? "pet-arena",
          accounts: parseAccountSelector(flags),
          concurrency: parsePositiveInt(flags, "concurrency", defaultConcurrency),
          dryRun: flags.has("dry-run"),
          maxPasses: flags.has("passes") ? parsePositiveInt(flags, "passes", 1) : null,
          ...(flags.has("daily-limit") ? { dailyLimit: parsePositiveInt(flags, "daily-limit", 20) } : {}),
          ...(intervalMinutes !== undefined
            ? { intervalMs: parsePositiveInt(flags, "interval", 10) * 60_000 }
            : {}),
          strategy: strategy as "lowest-win-rate" | "highest-rank" | "lowest-rank",
        },
        logger,
      );
      return 0;
    }
    case "discover":
      await runDiscovery(
        config,
        { anonymous, portalOnly: flags.has("portal-only"), skipWorld: flags.has("skip-world") },
        logger,
      );
      return 0;
    case "click":
      await runClick(
        config,
        {
          ...(parseCoordinate(flags) !== undefined ? { point: parseCoordinate(flags)! } : {}),
          requireGameArea: !flags.has("anywhere"),
          execute: flags.has("execute"),
          ...(flags.get("authorized-by") !== undefined ? { authorizedBy: flags.get("authorized-by")! } : {}),
          anonymous,
          label: flags.get("label") ?? "click-test",
          enterWorld: flags.has("enter-world"),
        },
        logger,
      );
      return 0;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
      return 1;
  }
};

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const logger = createLogger("gamepilot");
    if (error instanceof ConfigError) logger.error(error.message);
    else logger.error(`Run failed: ${String(error)}`);
    process.exitCode = 1;
  });

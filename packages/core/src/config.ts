import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { BrowserRuntimeOptions } from "./types/browser";

/**
 * Configuration comes from the environment or a `.env` file - never from
 * literals in shared code. The game URL in particular must stay a single
 * configurable value so additional games/adapters can be pointed elsewhere.
 */

export interface GamePilotConfig {
  readonly gameUrl: string;
  /**
   * Entry point of the game client itself, when it lives on a different origin
   * than the portal. `null` means "same origin as `gameUrl`".
   */
  readonly gameClientUrl: string | null;
  readonly runtime: BrowserRuntimeOptions;
  /** Present only when credentials were supplied for an account you own. */
  readonly credentials: Credentials | null;
  /** Path to the multi-account registry. */
  readonly accountsFile: string;
  /** Render scale applied to background sessions. 1 = full. */
  readonly backgroundScale: number;
  /** Size of a revealed window, as a fraction of the viewport. 1 = full. */
  readonly revealScale: number;
}

export interface Credentials {
  readonly username: string;
  readonly password: string;
}

export class ConfigError extends Error {
  public override readonly name = "ConfigError";
}

/** Minimal `.env` reader. Avoids a dependency for a 20-line format. */
export const parseDotEnv = (contents: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
};

/**
 * Finds the workspace root by walking up from `from` looking for a marker file.
 *
 * Package scripts run with their own directory as cwd, so `.env` and the
 * artifacts directory must be anchored to the repository root rather than to
 * wherever the process happened to start.
 */
export const findWorkspaceRoot = (from = process.cwd()): string => {
  const markers = ["pnpm-workspace.yaml", ".git"];
  let current = resolve(from);
  for (;;) {
    if (markers.some((marker) => existsSync(join(current, marker)))) return current;
    const parent = dirname(current);
    if (parent === current) return resolve(from);
    current = parent;
  }
};

/** Resolves a configured path against the workspace root when it is relative. */
export const resolveFromWorkspace = (path: string, root = findWorkspaceRoot()): string =>
  isAbsolute(path) ? path : resolve(root, path);

/**
 * Loads `.env` into `process.env` without overwriting existing variables.
 * Looks in the workspace root when no explicit path is given.
 */
export const loadDotEnv = (path = join(findWorkspaceRoot(), ".env")): void => {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch {
    return; // Absent .env is normal; real env vars may already be set.
  }
  for (const [key, value] of Object.entries(parseDotEnv(contents))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
};

const readString = (env: NodeJS.ProcessEnv, key: string, fallback?: string): string => {
  const value = env[key];
  if (value !== undefined && value.trim() !== "") return value.trim();
  if (fallback !== undefined) return fallback;
  throw new ConfigError(`Missing required configuration: ${key}. Copy .env.example to .env and fill it in.`);
};

const readNumber = (env: NodeJS.ProcessEnv, key: string, fallback: number): number => {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new ConfigError(`${key} must be a number, got "${raw}".`);
  return parsed;
};

const readBoolean = (env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean => {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new ConfigError(`${key} must be a boolean, got "${raw}".`);
};

const assertHttpUrl = (value: string, key: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${key} must be an absolute URL, got "${value}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError(`${key} must use http(s), got "${parsed.protocol}".`);
  }
  return parsed.toString();
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): GamePilotConfig => {
  const gameUrl = assertHttpUrl(readString(env, "GAMEPILOT_GAME_URL"), "GAMEPILOT_GAME_URL");

  const username = env["GAMEPILOT_ACCOUNT_USERNAME"]?.trim() ?? "";
  const password = env["GAMEPILOT_ACCOUNT_PASSWORD"]?.trim() ?? "";
  if ((username === "") !== (password === "")) {
    throw new ConfigError(
      "GAMEPILOT_ACCOUNT_USERNAME and GAMEPILOT_ACCOUNT_PASSWORD must be set together (or both left empty).",
    );
  }

  /**
   * Render scale for sessions running in the background.
   *
   * The game paints a WebGL canvas continuously, and with no real GPU that
   * rasterising dominates CPU use - measured at ~735% for one session at 1.0.
   * Lowering it shrinks the pixels drawn without touching CSS layout, so every
   * selector and bounding box stays identical. Measured: 0.25 costs ~180%,
   * 0.15 ~146%; at 0.1 the client fails to enter the world, so the floor is
   * clamped well above that.
   */
  const backgroundScale = Math.min(
    1,
    Math.max(0.2, readNumber(env, "GAMEPILOT_BACKGROUND_SCALE", 0.25)),
  );

  /**
   * How much of the configured viewport a revealed window uses.
   *
   * A window exists to be looked at, so it renders at full quality - but it
   * need not be full size. Half the dimensions is a quarter of the pixels.
   * Measured: 800x450 still enters the world and reads the HUD; 640x360 does
   * not, so the result is floored rather than trusted blindly.
   */
  const revealScale = Math.min(
    1,
    Math.max(0.25, readNumber(env, "GAMEPILOT_REVEAL_SCALE", 0.5)),
  );

  const rawClientUrl = env["GAMEPILOT_GAME_CLIENT_URL"]?.trim() ?? "";
  const gameClientUrl =
    rawClientUrl === "" ? null : assertHttpUrl(rawClientUrl, "GAMEPILOT_GAME_CLIENT_URL");

  // Defaulted rather than optional: persisting one state file per account is
  // what lets multi-account runs skip the login form, and it needs no setup.
  const storageStateDir = resolveFromWorkspace(
    readString(env, "GAMEPILOT_STORAGE_STATE_DIR", ".gamepilot/state"),
  );
  const accountsFile = resolveFromWorkspace(readString(env, "GAMEPILOT_ACCOUNTS_FILE", "accounts.json"));

  return {
    gameUrl,
    gameClientUrl,
    runtime: {
      headless: readBoolean(env, "GAMEPILOT_HEADLESS", true),
      viewport: {
        width: readNumber(env, "GAMEPILOT_VIEWPORT_WIDTH", 1600),
        height: readNumber(env, "GAMEPILOT_VIEWPORT_HEIGHT", 900),
      },
      deviceScaleFactor: readNumber(env, "GAMEPILOT_DEVICE_SCALE_FACTOR", 1),
      timeoutMs: readNumber(env, "GAMEPILOT_TIMEOUT_MS", 45_000),
      slowMoMs: readNumber(env, "GAMEPILOT_SLOW_MO_MS", 0),
      artifactsDir: resolveFromWorkspace(readString(env, "GAMEPILOT_ARTIFACTS_DIR", "artifacts")),
      instrumentCanvas: readBoolean(env, "GAMEPILOT_INSTRUMENT_CANVAS", true),
      storageStateDir,
    },
    accountsFile,
    backgroundScale,
    revealScale,
    credentials: username !== "" && password !== "" ? { username, password } : null,
  };
};

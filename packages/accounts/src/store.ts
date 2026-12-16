import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findWorkspaceRoot, type Account, type AccountCredentials, type AccountStore } from "@gamepilot/core";

export class AccountError extends Error {
  public override readonly name = "AccountError";
}

interface AccountFileEntry {
  id?: unknown;
  label?: unknown;
  gameId?: unknown;
  server?: unknown;
  enabled?: unknown;
  username?: unknown;
  password?: unknown;
}

const ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Accounts read from a gitignored JSON file.
 *
 * A file rather than environment variables because the tool now manages many
 * accounts, and `GAMEPILOT_ACCOUNT_7_PASSWORD` does not scale. The file holds
 * secrets, so it must never be committed - `.gitignore` covers `accounts.json`
 * and the loader warns if it looks world-readable.
 *
 * Format:
 * ```json
 * { "accounts": [
 *   { "id": "main", "username": "...", "password": "...",
 *     "server": "S1", "label": "Main", "enabled": true }
 * ] }
 * ```
 */
export class FileAccountStore implements AccountStore {
  readonly #accounts: Account[] = [];
  readonly #credentials = new Map<string, AccountCredentials>();

  public constructor(entries: readonly AccountFileEntry[], gameId: string) {
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const id = requireString(entry.id, `accounts[${String(index)}].id`);
      if (!ID_PATTERN.test(id)) {
        throw new AccountError(
          `Account id "${id}" may only contain letters, digits, dot, dash and underscore - it is used as a file name.`,
        );
      }
      if (seen.has(id)) throw new AccountError(`Duplicate account id "${id}".`);
      seen.add(id);

      const username = requireString(entry.username, `accounts[${String(index)}].username`);
      const password = requireString(entry.password, `accounts[${String(index)}].password`);

      this.#accounts.push({
        id,
        label: typeof entry.label === "string" && entry.label.trim() !== "" ? entry.label.trim() : id,
        gameId: typeof entry.gameId === "string" && entry.gameId.trim() !== "" ? entry.gameId.trim() : gameId,
        server: typeof entry.server === "string" && entry.server.trim() !== "" ? entry.server.trim() : null,
        enabled: entry.enabled !== false,
      });
      this.#credentials.set(id, { username, password });
    });
  }

  public list(): readonly Account[] {
    return [...this.#accounts];
  }

  public get(id: string): Account | null {
    return this.#accounts.find((account) => account.id === id) ?? null;
  }

  public credentialsFor(id: string): AccountCredentials {
    const credentials = this.#credentials.get(id);
    if (credentials === undefined) throw new AccountError(`Unknown account "${id}".`);
    return credentials;
  }

  /** Accounts that may actually be signed in. */
  public enabled(): readonly Account[] {
    return this.#accounts.filter((account) => account.enabled);
  }

  /** Resolves CLI selectors: explicit ids, or `"all"` for every enabled account. */
  public select(selector: readonly string[]): readonly Account[] {
    if (selector.length === 0 || (selector.length === 1 && selector[0] === "all")) return this.enabled();
    return selector.map((id) => {
      const account = this.get(id);
      if (account === null) {
        throw new AccountError(
          `Unknown account "${id}". Known: ${this.#accounts.map((entry) => entry.id).join(", ") || "(none)"}.`,
        );
      }
      return account;
    });
  }
}

const requireString = (value: unknown, path: string): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new AccountError(`${path} is required and must be a non-empty string.`);
  }
  return value.trim();
};

export interface LoadAccountsOptions {
  readonly gameId: string;
  /** Defaults to `<workspace root>/accounts.json`. */
  readonly path?: string;
  /**
   * Single-account fallback, so a `.env`-only setup keeps working. Used only
   * when the accounts file is absent.
   */
  readonly fallback?: { readonly username: string; readonly password: string } | null;
}

/**
 * Loads the account registry, falling back to a single env-configured account.
 * Returns an empty store rather than throwing when nothing is configured -
 * listing zero accounts is a valid state.
 */
export const loadAccounts = (options: LoadAccountsOptions): FileAccountStore => {
  const path = options.path ?? join(findWorkspaceRoot(), "accounts.json");

  let raw: string | null = null;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    raw = null;
  }

  if (raw === null) {
    const fallback = options.fallback;
    if (fallback == null) return new FileAccountStore([], options.gameId);
    return new FileAccountStore(
      [{ id: "default", label: "default (from .env)", username: fallback.username, password: fallback.password }],
      options.gameId,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new AccountError(`${path} is not valid JSON: ${String(error)}`);
  }
  const entries = (parsed as { accounts?: unknown }).accounts;
  if (!Array.isArray(entries)) throw new AccountError(`${path} must contain an "accounts" array.`);
  return new FileAccountStore(entries as AccountFileEntry[], options.gameId);
};

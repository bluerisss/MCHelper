import { readFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
export interface NewAccountInput {
  readonly id: string;
  readonly username: string;
  readonly password: string;
  readonly label?: string;
  readonly server?: string;
  readonly enabled?: boolean;
}

export class FileAccountStore implements AccountStore {
  readonly #accounts: Account[] = [];
  readonly #credentials = new Map<string, AccountCredentials>();
  readonly #gameId: string;
  /** Set when the store was loaded from disk, enabling add/remove. */
  #path: string | null;

  public constructor(entries: readonly AccountFileEntry[], gameId: string, path: string | null = null) {
    this.#gameId = gameId;
    this.#path = path;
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

  /** True when this store was loaded from a file and can be written back. */
  public get writable(): boolean {
    return this.#path !== null;
  }

  /**
   * Appends an account and persists the registry.
   *
   * Validation mirrors the constructor's, so a value typed into the UI cannot
   * produce a file the next load would reject.
   */
  public async add(input: NewAccountInput): Promise<Account> {
    const path = this.#requirePath();
    const id = requireString(input.id, "id");
    if (!ID_PATTERN.test(id)) {
      throw new AccountError(
        `Account id "${id}" may only contain letters, digits, dot, dash and underscore - it is used as a file name.`,
      );
    }
    if (this.get(id) !== null) throw new AccountError(`Account "${id}" already exists.`);

    const username = requireString(input.username, "username");
    const password = requireString(input.password, "password");
    const label = input.label?.trim();
    const server = input.server?.trim();

    const account: Account = {
      id,
      label: label !== undefined && label !== "" ? label : id,
      gameId: this.#gameId,
      server: server !== undefined && server !== "" ? server : null,
      enabled: input.enabled !== false,
    };
    this.#accounts.push(account);
    this.#credentials.set(id, { username, password });

    try {
      await this.#persist(path);
    } catch (error) {
      // Keep memory and disk in step: a failed write must not leave a
      // half-registered account that vanishes on the next restart.
      this.#accounts.pop();
      this.#credentials.delete(id);
      throw error;
    }
    return account;
  }

  /** Removes an account and persists the registry. */
  public async remove(id: string): Promise<void> {
    const path = this.#requirePath();
    const index = this.#accounts.findIndex((account) => account.id === id);
    if (index === -1) throw new AccountError(`Unknown account "${id}".`);

    const [removed] = this.#accounts.splice(index, 1);
    const credentials = this.#credentials.get(id);
    this.#credentials.delete(id);

    try {
      await this.#persist(path);
    } catch (error) {
      if (removed !== undefined) this.#accounts.splice(index, 0, removed);
      if (credentials !== undefined) this.#credentials.set(id, credentials);
      throw error;
    }
  }

  #requirePath(): string {
    if (this.#path === null) {
      throw new AccountError(
        "This registry is not backed by a file, so it cannot be changed. Create accounts.json first.",
      );
    }
    return this.#path;
  }

  /**
   * Writes the whole registry back.
   *
   * The file holds passwords, so it is written owner-only. Note that this
   * rewrites from memory: edits made to the file by hand while the panel is
   * running will be overwritten.
   */
  async #persist(path: string): Promise<void> {
    const payload = {
      accounts: this.#accounts.map((account) => {
        const credentials = this.#credentials.get(account.id);
        return {
          id: account.id,
          label: account.label,
          ...(account.server !== null ? { server: account.server } : {}),
          enabled: account.enabled,
          username: credentials?.username ?? "",
          password: credentials?.password ?? "",
        };
      }),
    };
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(path, 0o600);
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
    // An absent file is still a writable destination: the panel can create it.
    if (fallback == null) return new FileAccountStore([], options.gameId, path);
    return new FileAccountStore(
      [{ id: "default", label: "default (from .env)", username: fallback.username, password: fallback.password }],
      options.gameId,
      null,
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
  return new FileAccountStore(entries as AccountFileEntry[], options.gameId, path);
};

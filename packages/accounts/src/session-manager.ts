import {
  createLogger,
  type Account,
  type AccountSession,
  type AccountSessionState,
  type AccountStore,
  type AuthOutcome,
  type BrowserRuntime,
  type BrowserSession,
  type GameAuthenticator,
  type Logger,
} from "@gamepilot/core";

export interface ManagedAccountSession extends AccountSession {
  readonly auth: AuthOutcome | null;
  /** Wall-clock milliseconds spent opening and signing in. */
  readonly openDurationMs: number;
}

export interface SessionManagerOptions {
  readonly runtime: BrowserRuntime;
  readonly authenticator: GameAuthenticator;
  readonly store: AccountStore;
  readonly logger?: Logger;
  /** How many accounts to sign in at once. Default 3, capped at MAX_CONCURRENCY. */
  readonly concurrency?: number;
  /** Persist cookies per account so later runs skip the login form. Default true. */
  readonly persistState?: boolean;
}

/**
 * Runs one browser context per account, several at a time.
 *
 * Isolation comes from the runtime: each account gets its own context, so
 * cookies, storage and cache never mix. That is the whole multi-account
 * mechanism - there is no token juggling and no shared global state here.
 *
 * Signing in is bounded by `concurrency` rather than fired off all at once:
 * a login burst from one IP is both slow and rude to the game's servers.
 */
/**
 * Ceiling on simultaneous sign-ins. Each account holds a live browser context
 * for the whole run, so this is a memory bound as much as a politeness one:
 * budget roughly 150-250 MB of Chromium per account.
 */
export const MAX_CONCURRENCY = 10;

export class AccountSessionManager {
  readonly #runtime: BrowserRuntime;
  readonly #authenticator: GameAuthenticator;
  readonly #store: AccountStore;
  readonly #logger: Logger;
  readonly #concurrency: number;
  readonly #persistState: boolean;
  readonly #sessions = new Map<string, ManagedAccountSession>();

  public constructor(options: SessionManagerOptions) {
    this.#runtime = options.runtime;
    this.#authenticator = options.authenticator;
    this.#store = options.store;
    this.#logger = options.logger ?? createLogger("accounts");
    const requested = Math.max(1, options.concurrency ?? 3);
    this.#concurrency = Math.min(requested, MAX_CONCURRENCY);
    if (requested > MAX_CONCURRENCY) {
      this.#logger.warn(
        `Concurrency ${String(requested)} exceeds the ${String(MAX_CONCURRENCY)} cap; using ${String(MAX_CONCURRENCY)}.`,
      );
    }
    this.#persistState = options.persistState ?? true;
  }

  public sessions(): readonly ManagedAccountSession[] {
    return [...this.#sessions.values()];
  }

  public get(accountId: string): ManagedAccountSession | null {
    return this.#sessions.get(accountId) ?? null;
  }

  /** Ready sessions only - the ones safe to drive. */
  public ready(): readonly ManagedAccountSession[] {
    return this.sessions().filter((entry) => entry.state === "ready");
  }

  /**
   * Opens and signs in one account. Never throws for an authentication
   * failure: the failure is recorded on the session so a batch run can report
   * every account's outcome instead of aborting on the first bad password.
   */
  public async open(account: Account): Promise<ManagedAccountSession> {
    const existing = this.#sessions.get(account.id);
    if (existing !== undefined && existing.state === "ready") return existing;

    const startedAt = Date.now();
    const openedAt = new Date().toISOString();
    let session: BrowserSession | null = null;

    try {
      session = await this.#runtime.createSession(
        this.#persistState ? { storageKey: account.id } : {},
      );
      await this.#authenticator.openLogin(session);

      let auth: AuthOutcome;
      if (await this.#authenticator.isAuthenticated(session)) {
        this.#logger.info(`[${account.id}] resumed a saved session`);
        auth = { success: true, notice: null, reusedSession: true };
      } else {
        const credentials = this.#store.credentialsFor(account.id);
        auth = await this.#authenticator.authenticate(session, credentials);
      }

      if (!auth.success) {
        this.#logger.warn(`[${account.id}] sign-in failed: ${auth.notice ?? "no message from the game"}`);
        return this.#record({
          account,
          session,
          state: "failed",
          error: auth.notice ?? "Authentication failed.",
          openedAt,
          auth,
          openDurationMs: Date.now() - startedAt,
        });
      }

      if (this.#persistState) await session.saveStorageState();
      this.#logger.info(`[${account.id}] ready${auth.reusedSession ? " (saved session)" : ""}`);
      return this.#record({
        account,
        session,
        state: "ready",
        error: null,
        openedAt,
        auth,
        openDurationMs: Date.now() - startedAt,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#logger.error(`[${account.id}] could not be opened: ${message}`);
      if (session !== null) await session.close().catch(() => undefined);
      return this.#record({
        account,
        session: session ?? nullSession(account.id),
        state: "failed",
        error: message,
        openedAt,
        auth: null,
        openDurationMs: Date.now() - startedAt,
      });
    }
  }

  /** Opens several accounts, at most `concurrency` at a time. */
  public async openMany(accounts: readonly Account[]): Promise<readonly ManagedAccountSession[]> {
    const queue = [...accounts];
    const results: ManagedAccountSession[] = [];

    const worker = async (): Promise<void> => {
      for (;;) {
        const account = queue.shift();
        if (account === undefined) return;
        results.push(await this.open(account));
      }
    };

    await Promise.all(Array.from({ length: Math.min(this.#concurrency, queue.length) }, worker));
    // Preserve the caller's ordering regardless of completion order.
    return accounts
      .map((account) => results.find((entry) => entry.account.id === account.id))
      .filter((entry): entry is ManagedAccountSession => entry !== undefined);
  }

  public async close(accountId: string): Promise<void> {
    const entry = this.#sessions.get(accountId);
    if (entry === undefined) return;
    if (this.#persistState && entry.state === "ready") {
      await entry.session.saveStorageState().catch(() => null);
    }
    await entry.session.close().catch(() => undefined);
    this.#sessions.set(accountId, { ...entry, state: "closed" });
  }

  public async closeAll(): Promise<void> {
    await Promise.allSettled([...this.#sessions.keys()].map((id) => this.close(id)));
  }

  #record(entry: ManagedAccountSession): ManagedAccountSession {
    this.#sessions.set(entry.account.id, entry);
    return entry;
  }
}

/** Placeholder so a failed open still yields a well-formed record. */
const nullSession = (accountId: string): BrowserSession => {
  const unavailable = (): never => {
    throw new Error(`Session for account "${accountId}" was never opened.`);
  };
  return new Proxy({} as BrowserSession, {
    get: (_target, property) => {
      if (property === "id") return `unopened:${accountId}`;
      if (property === "close") return async (): Promise<void> => undefined;
      return unavailable;
    },
  });
};

export const summariseSessions = (
  sessions: readonly ManagedAccountSession[],
): Record<AccountSessionState, number> => {
  const counts: Record<AccountSessionState, number> = {
    idle: 0,
    authenticating: 0,
    ready: 0,
    failed: 0,
    closed: 0,
  };
  for (const entry of sessions) counts[entry.state] += 1;
  return counts;
};

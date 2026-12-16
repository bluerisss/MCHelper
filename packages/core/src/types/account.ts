import type { BrowserSession } from "./browser";

/**
 * An account the operator owns and has authorised for automation.
 *
 * Credentials are kept out of this type on purpose: `Account` is safe to log,
 * serialise into artifacts and pass around. The secret half lives in
 * `AccountCredentials` and is only ever handed to an authenticator.
 */
export interface Account {
  /** Stable key used on the CLI and as the storage-state file name. */
  readonly id: string;
  /** Human label for reports. Defaults to the id. */
  readonly label: string;
  /** Game this account belongs to, matching `GameMetadata.id`. */
  readonly gameId: string;
  /** Server/shard the account plays on, when the game has several. */
  readonly server: string | null;
  /** Disabled accounts are listed but never logged in. */
  readonly enabled: boolean;
}

export interface AccountCredentials {
  readonly username: string;
  readonly password: string;
}

/** An account plus its secret half. Never log or serialise this. */
export interface AccountWithCredentials {
  readonly account: Account;
  readonly credentials: AccountCredentials;
}

export interface AccountStore {
  list(): readonly Account[];
  get(id: string): Account | null;
  /** Throws when the account is unknown or has no usable credentials. */
  credentialsFor(id: string): AccountCredentials;
}

/**
 * Game-specific sign-in, expressed so the session manager does not need to
 * know anything about the game. Adapters implement this.
 */
export interface GameAuthenticator {
  /** Navigate to wherever sign-in happens. */
  openLogin(session: BrowserSession): Promise<void>;
  isAuthenticated(session: BrowserSession): Promise<boolean>;
  authenticate(session: BrowserSession, credentials: AccountCredentials): Promise<AuthOutcome>;
}

export interface AuthOutcome {
  readonly success: boolean;
  /** Message reported by the game, if any. Must never contain credentials. */
  readonly notice: string | null;
  /** True when an existing stored session was reused instead of signing in. */
  readonly reusedSession: boolean;
}

export type AccountSessionState = "idle" | "authenticating" | "ready" | "failed" | "closed";

/** A browser session bound to one account. */
export interface AccountSession {
  readonly account: Account;
  readonly session: BrowserSession;
  readonly state: AccountSessionState;
  /** Populated when `state` is `"failed"`. */
  readonly error: string | null;
  readonly openedAt: string;
}

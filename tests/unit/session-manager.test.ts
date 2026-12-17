import { describe, expect, it, vi } from "vitest";
import { AccountSessionManager, FileAccountStore, MAX_CONCURRENCY, summariseSessions } from "@gamepilot/accounts";
import type {
  AccountCredentials,
  BrowserRuntime,
  BrowserSession,
  GameAuthenticator,
  SessionOptions,
} from "@gamepilot/core";

/**
 * The manager is pure orchestration, so it is tested against fakes rather than
 * a real browser: that keeps the concurrency and failure-isolation behaviour
 * fast to assert and independent of any game.
 */

const store = new FileAccountStore(
  [
    { id: "a", username: "ua", password: "pa" },
    { id: "b", username: "ub", password: "pb" },
    { id: "c", username: "uc", password: "pc" },
  ],
  "test-game",
);

interface FakeSession extends BrowserSession {
  readonly savedStates: string[];
  readonly closed: () => boolean;
}

const makeSession = (id: string): FakeSession => {
  const savedStates: string[] = [];
  let isClosed = false;
  return {
    id,
    savedStates,
    closed: () => isClosed,
    saveStorageState: async () => {
      savedStates.push(id);
      return `/tmp/${id}.json`;
    },
    close: async () => {
      isClosed = true;
    },
  } as unknown as FakeSession;
};

interface FakeRuntimeResult {
  runtime: BrowserRuntime;
  sessions: FakeSession[];
  storageKeys: (string | undefined)[];
  concurrentPeak: () => number;
}

const makeRuntime = (): FakeRuntimeResult => {
  const sessions: FakeSession[] = [];
  const storageKeys: (string | undefined)[] = [];
  return {
    sessions,
    storageKeys,
    concurrentPeak: () => 0,
    runtime: {
      options: {} as BrowserRuntime["options"],
      isLaunched: true,
      launch: async () => undefined,
      close: async () => undefined,
      createSession: async (options?: SessionOptions) => {
        storageKeys.push(options?.storageKey);
        const session = makeSession(`session-${String(sessions.length)}`);
        sessions.push(session);
        return session;
      },
    },
  };
};

interface AuthOptions {
  readonly alreadyAuthenticated?: boolean;
  readonly failFor?: readonly string[];
  readonly throwFor?: readonly string[];
  readonly delayMs?: number;
  readonly track?: { active: number; peak: number };
}

const makeAuthenticator = (options: AuthOptions = {}): GameAuthenticator & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    openLogin: async () => {
      if (options.track !== undefined) {
        options.track.active += 1;
        options.track.peak = Math.max(options.track.peak, options.track.active);
      }
      if (options.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    },
    isAuthenticated: async () => options.alreadyAuthenticated === true,
    authenticate: async (_session, credentials: AccountCredentials) => {
      calls.push(credentials.username);
      if (options.track !== undefined) options.track.active -= 1;
      if (options.throwFor?.includes(credentials.username) === true) throw new Error("boom");
      const failed = options.failFor?.includes(credentials.username) === true;
      return { success: !failed, notice: failed ? "Sai mật khẩu" : null, reusedSession: false };
    },
  };
};

const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe("AccountSessionManager", () => {
  it("signs in an account and marks it ready", async () => {
    const { runtime } = makeRuntime();
    const authenticator = makeAuthenticator();
    const manager = new AccountSessionManager({ runtime, authenticator, store, logger: silentLogger });

    const entry = await manager.open(store.get("a")!);
    expect(entry.state).toBe("ready");
    expect(entry.error).toBeNull();
    expect(authenticator.calls).toEqual(["ua"]);
  });

  it("gives each account its own storage key, which is the isolation boundary", async () => {
    const fake = makeRuntime();
    const manager = new AccountSessionManager({
      runtime: fake.runtime,
      authenticator: makeAuthenticator(),
      store,
      logger: silentLogger,
    });

    await manager.openMany(store.select(["a", "b", "c"]));
    expect(fake.storageKeys).toHaveLength(3);
    expect(new Set(fake.storageKeys)).toEqual(new Set(["a", "b", "c"]));
  });

  it("persists state after a successful sign-in", async () => {
    const fake = makeRuntime();
    const manager = new AccountSessionManager({
      runtime: fake.runtime,
      authenticator: makeAuthenticator(),
      store,
      logger: silentLogger,
    });

    await manager.open(store.get("a")!);
    expect(fake.sessions[0]?.savedStates).toEqual(["session-0"]);
  });

  it("skips the login form when a saved session is still valid", async () => {
    const { runtime } = makeRuntime();
    const authenticator = makeAuthenticator({ alreadyAuthenticated: true });
    const manager = new AccountSessionManager({ runtime, authenticator, store, logger: silentLogger });

    const entry = await manager.open(store.get("a")!);
    expect(entry.state).toBe("ready");
    expect(entry.auth?.reusedSession).toBe(true);
    expect(authenticator.calls).toEqual([]);
  });

  it("does not persist state when persistence is disabled", async () => {
    const fake = makeRuntime();
    const manager = new AccountSessionManager({
      runtime: fake.runtime,
      authenticator: makeAuthenticator(),
      store,
      logger: silentLogger,
      persistState: false,
    });

    await manager.open(store.get("a")!);
    expect(fake.storageKeys).toEqual([undefined]);
    expect(fake.sessions[0]?.savedStates).toEqual([]);
  });

  it("records a failed sign-in instead of throwing", async () => {
    const { runtime } = makeRuntime();
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator({ failFor: ["ua"] }),
      store,
      logger: silentLogger,
    });

    const entry = await manager.open(store.get("a")!);
    expect(entry.state).toBe("failed");
    expect(entry.error).toBe("Sai mật khẩu");
  });

  it("isolates failures: one bad account does not stop the others", async () => {
    const { runtime } = makeRuntime();
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator({ failFor: ["ub"], throwFor: ["uc"] }),
      store,
      logger: silentLogger,
    });

    const results = await manager.openMany(store.select(["a", "b", "c"]));
    expect(results.map((entry) => `${entry.account.id}:${entry.state}`)).toEqual([
      "a:ready",
      "b:failed",
      "c:failed",
    ]);
    expect(manager.ready().map((entry) => entry.account.id)).toEqual(["a"]);
  });

  it("preserves the requested order regardless of completion order", async () => {
    const { runtime } = makeRuntime();
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator({ delayMs: 5 }),
      store,
      logger: silentLogger,
      concurrency: 3,
    });

    const results = await manager.openMany(store.select(["c", "a", "b"]));
    expect(results.map((entry) => entry.account.id)).toEqual(["c", "a", "b"]);
  });

  it("never exceeds the configured concurrency", async () => {
    const track = { active: 0, peak: 0 };
    const { runtime } = makeRuntime();
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator({ delayMs: 20, track }),
      store,
      logger: silentLogger,
      concurrency: 2,
    });

    await manager.openMany(store.select(["a", "b", "c"]));
    expect(track.peak).toBeLessThanOrEqual(2);
  });

  it("caps concurrency so a large roster cannot exhaust memory", async () => {
    const track = { active: 0, peak: 0 };
    const { runtime } = makeRuntime();
    const many = new FileAccountStore(
      Array.from({ length: 12 }, (_unused, index) => ({
        id: `acct${String(index)}`,
        username: `u${String(index)}`,
        password: "p",
      })),
      "test-game",
    );
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator({ delayMs: 10, track }),
      store: many,
      logger: silentLogger,
      concurrency: 50,
    });

    await manager.openMany(many.select(["all"]));
    expect(track.peak).toBeLessThanOrEqual(MAX_CONCURRENCY);
    expect(manager.ready()).toHaveLength(12);
  });

  it("supports a ten-account roster", async () => {
    const { runtime } = makeRuntime();
    const ten = new FileAccountStore(
      Array.from({ length: 10 }, (_unused, index) => ({
        id: `a${String(index)}`,
        username: `u${String(index)}`,
        password: "p",
      })),
      "test-game",
    );
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator(),
      store: ten,
      logger: silentLogger,
      concurrency: 10,
    });

    const results = await manager.openMany(ten.select(["all"]));
    expect(results).toHaveLength(10);
    expect(results.every((entry) => entry.state === "ready")).toBe(true);
  });

  it("reuses an already-ready session instead of signing in twice", async () => {
    const { runtime } = makeRuntime();
    const authenticator = makeAuthenticator();
    const manager = new AccountSessionManager({ runtime, authenticator, store, logger: silentLogger });

    const first = await manager.open(store.get("a")!);
    const second = await manager.open(store.get("a")!);
    expect(second).toBe(first);
    expect(authenticator.calls).toEqual(["ua"]);
  });

  it("closes every session and marks them closed", async () => {
    const fake = makeRuntime();
    const manager = new AccountSessionManager({
      runtime: fake.runtime,
      authenticator: makeAuthenticator(),
      store,
      logger: silentLogger,
    });

    await manager.openMany(store.select(["a", "b"]));
    await manager.closeAll();

    expect(fake.sessions.every((session) => session.closed())).toBe(true);
    expect(manager.sessions().every((entry) => entry.state === "closed")).toBe(true);
  });
});

describe("summariseSessions", () => {
  it("counts states", async () => {
    const { runtime } = makeRuntime();
    const manager = new AccountSessionManager({
      runtime,
      authenticator: makeAuthenticator({ failFor: ["ub"] }),
      store,
      logger: silentLogger,
    });
    const sessions = await manager.openMany(store.select(["a", "b"]));
    expect(summariseSessions(sessions)).toMatchObject({ ready: 1, failed: 1 });
  });
});

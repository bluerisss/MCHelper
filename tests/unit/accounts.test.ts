import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountError, FileAccountStore, loadAccounts } from "@gamepilot/accounts";

const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "main",
  username: "user",
  password: "pass",
  ...overrides,
});

describe("FileAccountStore", () => {
  it("applies defaults for label, gameId, server and enabled", () => {
    const store = new FileAccountStore([entry()], "magic-campus");
    const account = store.get("main");
    expect(account).toEqual({
      id: "main",
      label: "main",
      gameId: "magic-campus",
      server: null,
      enabled: true,
    });
  });

  it("keeps credentials out of the Account object", () => {
    const store = new FileAccountStore([entry({ password: "s3cret" })], "g");
    expect(JSON.stringify(store.list())).not.toContain("s3cret");
    expect(store.credentialsFor("main")).toEqual({ username: "user", password: "s3cret" });
  });

  it("rejects a missing username or password", () => {
    expect(() => new FileAccountStore([{ id: "a", password: "p" }], "g")).toThrowError(AccountError);
    expect(() => new FileAccountStore([{ id: "a", username: "u" }], "g")).toThrowError(AccountError);
  });

  it("rejects duplicate ids", () => {
    expect(() => new FileAccountStore([entry(), entry()], "g")).toThrowError(/Duplicate/);
  });

  it.each(["../escape", "has space", "slash/es", "dollar$"])("rejects unsafe id %s", (id) => {
    // Ids become storage-state file names, so path characters must not pass.
    expect(() => new FileAccountStore([entry({ id })], "g")).toThrowError(AccountError);
  });

  it.each(["main", "acct_1", "a.b-c", "ABC123"])("accepts safe id %s", (id) => {
    expect(() => new FileAccountStore([entry({ id })], "g")).not.toThrow();
  });

  it("throws for unknown credentials rather than returning empty ones", () => {
    const store = new FileAccountStore([entry()], "g");
    expect(() => store.credentialsFor("nope")).toThrowError(/Unknown account/);
  });

  describe("select", () => {
    const store = new FileAccountStore(
      [entry({ id: "a" }), entry({ id: "b" }), entry({ id: "c", enabled: false })],
      "g",
    );

    it("returns enabled accounts for an empty selector", () => {
      expect(store.select([]).map((account) => account.id)).toEqual(["a", "b"]);
    });

    it('treats "all" as every enabled account', () => {
      expect(store.select(["all"]).map((account) => account.id)).toEqual(["a", "b"]);
    });

    it("returns explicitly named accounts in order, disabled included", () => {
      expect(store.select(["c", "a"]).map((account) => account.id)).toEqual(["c", "a"]);
    });

    it("names the known accounts when one is unknown", () => {
      expect(() => store.select(["ghost"])).toThrowError(/Unknown account "ghost"/);
    });
  });
});

describe("loadAccounts", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gamepilot-accounts-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns an empty store when nothing is configured", () => {
    const store = loadAccounts({ gameId: "g", path: join(dir, "missing.json") });
    expect(store.list()).toEqual([]);
  });

  it("falls back to a single env-configured account", () => {
    const store = loadAccounts({
      gameId: "g",
      path: join(dir, "missing.json"),
      fallback: { username: "u", password: "p" },
    });
    expect(store.list().map((account) => account.id)).toEqual(["default"]);
  });

  it("reads a registry file", async () => {
    const path = join(dir, "accounts.json");
    await writeFile(path, JSON.stringify({ accounts: [entry({ id: "x", server: "S1", label: "X" })] }), "utf8");
    const store = loadAccounts({ gameId: "g", path });
    expect(store.list()[0]).toMatchObject({ id: "x", server: "S1", label: "X" });
  });

  it("prefers the registry file over the env fallback", async () => {
    const path = join(dir, "accounts.json");
    const store = loadAccounts({ gameId: "g", path, fallback: { username: "u", password: "p" } });
    expect(store.list().map((account) => account.id)).toEqual(["x"]);
  });

  it("reports a malformed file instead of silently ignoring it", async () => {
    const path = join(dir, "bad.json");
    await writeFile(path, "{ not json", "utf8");
    expect(() => loadAccounts({ gameId: "g", path })).toThrowError(/not valid JSON/);
  });

  it("requires an accounts array", async () => {
    const path = join(dir, "shape.json");
    await writeFile(path, JSON.stringify({ users: [] }), "utf8");
    expect(() => loadAccounts({ gameId: "g", path })).toThrowError(/"accounts" array/);
  });
});

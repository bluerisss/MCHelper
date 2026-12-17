import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccountError, FileAccountStore, loadAccounts } from "@gamepilot/accounts";
import { tmpdir as _tmpdir } from "node:os";
void _tmpdir;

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

describe("registry edits", () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gamepilot-edit-"));
    path = join(dir, "accounts.json");
    await writeFile(path, JSON.stringify({ accounts: [entry({ id: "existing" })] }), "utf8");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const open = (): FileAccountStore => loadAccounts({ gameId: "g", path });

  it("reports a file-backed store as writable", () => {
    expect(open().writable).toBe(true);
  });

  it("treats an env fallback store as read-only", () => {
    const store = loadAccounts({
      gameId: "g",
      path: join(dir, "absent.json"),
      fallback: { username: "u", password: "p" },
    });
    expect(store.writable).toBe(false);
  });

  it("can still write when the file does not exist yet", async () => {
    const store = loadAccounts({ gameId: "g", path: join(dir, "fresh.json") });
    expect(store.writable).toBe(true);
    await store.add({ id: "first", username: "u", password: "p" });
    expect(store.list().map((account) => account.id)).toEqual(["first"]);
  });

  it("adds an account and persists it", async () => {
    const store = open();
    const account = await store.add({ id: "added", username: "u2", password: "p2", label: "Added", server: "S2" });

    expect(account).toMatchObject({ id: "added", label: "Added", server: "S2", enabled: true });
    expect(store.credentialsFor("added")).toEqual({ username: "u2", password: "p2" });

    const reloaded = loadAccounts({ gameId: "g", path });
    expect(reloaded.list().map((a) => a.id)).toEqual(["existing", "added"]);
    expect(reloaded.credentialsFor("added").password).toBe("p2");
  });

  it("writes the registry owner-only, because it holds passwords", async () => {
    await open().add({ id: "added", username: "u", password: "p" });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("defaults the label to the id and the server to null", async () => {
    const account = await open().add({ id: "bare", username: "u", password: "p" });
    expect(account).toMatchObject({ label: "bare", server: null });
  });

  it("treats blank optional fields as absent", async () => {
    const account = await open().add({ id: "blank", username: "u", password: "p", label: "  ", server: "" });
    expect(account).toMatchObject({ label: "blank", server: null });
  });

  it("rejects a duplicate id", async () => {
    await expect(open().add({ id: "existing", username: "u", password: "p" })).rejects.toThrowError(/already exists/);
  });

  it.each(["../escape", "has space", "a/b"])("rejects unsafe id %s", async (id) => {
    await expect(open().add({ id, username: "u", password: "p" })).rejects.toBeInstanceOf(AccountError);
  });

  it.each([
    ["username", { id: "x", username: "", password: "p" }],
    ["password", { id: "x", username: "u", password: "" }],
    ["id", { id: "", username: "u", password: "p" }],
  ])("requires a non-empty %s", async (_field, input) => {
    await expect(open().add(input)).rejects.toBeInstanceOf(AccountError);
  });

  it("does not half-register an account when the write fails", async () => {
    const store = loadAccounts({ gameId: "g", path: join(dir, "nope", "\u0000bad", "x.json") });
    await expect(store.add({ id: "ghost", username: "u", password: "p" })).rejects.toThrow();
    expect(store.get("ghost")).toBeNull();
    expect(() => store.credentialsFor("ghost")).toThrow();
  });

  it("removes an account and persists the removal", async () => {
    const store = open();
    await store.add({ id: "temp", username: "u", password: "p" });
    await store.remove("temp");

    expect(store.get("temp")).toBeNull();
    expect(loadAccounts({ gameId: "g", path }).list().map((a) => a.id)).toEqual(["existing"]);
  });

  it("rejects removing an unknown account", async () => {
    await expect(open().remove("ghost")).rejects.toThrowError(/Unknown account/);
  });

  it("round-trips every field through the file", async () => {
    await open().add({ id: "rt", username: "user", password: "pass", label: "Label", server: "S9", enabled: false });
    const raw = JSON.parse(await readFile(path, "utf8")) as { accounts: Record<string, unknown>[] };
    expect(raw.accounts.at(-1)).toEqual({
      id: "rt",
      label: "Label",
      server: "S9",
      enabled: false,
      username: "user",
      password: "pass",
    });
  });

  it("refuses edits on a read-only store", async () => {
    const store = loadAccounts({
      gameId: "g",
      path: join(dir, "absent.json"),
      fallback: { username: "u", password: "p" },
    });
    await expect(store.add({ id: "x", username: "u", password: "p" })).rejects.toThrowError(/not backed by a file/);
  });
});

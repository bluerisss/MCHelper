import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserRuntimeError, PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

/**
 * Per-account session persistence. This is what lets a multi-account run skip
 * the login form, so both the isolation and the file permissions matter.
 */
let fixtures: FixtureServer;
let root: string;
let runtime: PlaywrightBrowserRuntime;

beforeAll(async () => {
  fixtures = await startFixtureServer();
  root = await mkdtemp(join(tmpdir(), "gamepilot-state-"));
  runtime = new PlaywrightBrowserRuntime({
    headless: true,
    artifactsDir: join(root, "artifacts"),
    storageStateDir: join(root, "state"),
    timeoutMs: 20_000,
  });
  await runtime.launch();
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(root, { recursive: true, force: true });
});

describe("storage state", () => {
  it("writes a state file named after the storage key", async () => {
    const session = await runtime.createSession({ storageKey: "acct-one" });
    try {
      await session.navigate(fixtures.url("/dom-page.html"));
      await session.evaluate(() => localStorage.setItem("token-holder", "value-one"));
      const path = await session.saveStorageState();
      expect(path).toBe(join(root, "state", "acct-one.json"));
      expect(JSON.parse(await readFile(path!, "utf8"))).toHaveProperty("origins");
    } finally {
      await session.close();
    }
  });

  it("writes it owner-only, because it holds the auth cookie", async () => {
    const mode = (await stat(join(root, "state", "acct-one.json"))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("restores the saved state into a new session", async () => {
    const session = await runtime.createSession({ storageKey: "acct-one" });
    try {
      await session.navigate(fixtures.url("/dom-page.html"));
      expect(await session.evaluate(() => localStorage.getItem("token-holder"))).toBe("value-one");
    } finally {
      await session.close();
    }
  });

  it("keeps accounts isolated from each other", async () => {
    const session = await runtime.createSession({ storageKey: "acct-two" });
    try {
      await session.navigate(fixtures.url("/dom-page.html"));
      expect(await session.evaluate(() => localStorage.getItem("token-holder"))).toBeNull();
    } finally {
      await session.close();
    }
  });

  it("is a no-op without a storage key", async () => {
    const session = await runtime.createSession();
    try {
      expect(await session.saveStorageState()).toBeNull();
    } finally {
      await session.close();
    }
  });

  it.each(["../escape", "with/slash", "with space"])("rejects unsafe storage key %s", async (storageKey) => {
    await expect(runtime.createSession({ storageKey })).rejects.toBeInstanceOf(BrowserRuntimeError);
  });

  it("ignores persistence when no storage directory is configured", async () => {
    const plain = new PlaywrightBrowserRuntime({ headless: true, artifactsDir: join(root, "artifacts") });
    await plain.launch();
    try {
      const session = await plain.createSession({ storageKey: "anything" });
      expect(await session.saveStorageState()).toBeNull();
    } finally {
      await plain.close();
    }
  });
});

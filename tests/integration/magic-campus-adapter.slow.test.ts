import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import { MagicCampusAdapter } from "@gamepilot/adapter-magic-campus";
import type { BrowserSession } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

/**
 * The adapter is exercised against local fixtures that reproduce the markup
 * observed on the live site. No test here reaches the real game or uses a real
 * account.
 */
let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;
let session: BrowserSession;
let adapter: MagicCampusAdapter;

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-adapter-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 20_000 });
  await runtime.launch();
  session = await runtime.createSession();
  adapter = new MagicCampusAdapter({
    portalUrl: fixtures.url("/portal-page.html"),
    clientUrl: fixtures.url("/client-page.html"),
    clientSettleMs: 100,
  });
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

describe("metadata", () => {
  it("declares only Phase 1 capabilities", () => {
    expect(adapter.metadata.id).toBe("magic-campus");
    expect(adapter.metadata.capabilities).toEqual([
      "discovery",
      "canvas-inspection",
      "dry-run-click",
      "authenticated-session",
    ]);
    expect(adapter.metadata.capabilities).not.toContain("farming");
  });

  it("takes its URL from configuration rather than hardcoding one", () => {
    expect(adapter.metadata.url).toBe(fixtures.url("/portal-page.html"));
    expect(adapter.clientUrl).toBe(fixtures.url("/client-page.html"));
  });

  it("falls back to the portal origin when no client URL is configured", () => {
    const fallback = new MagicCampusAdapter({ portalUrl: "https://example.test/" });
    expect(fallback.clientUrl).toBe("https://example.test/");
  });
});

describe("portal observation", () => {
  it("classifies the portal as DOM-rendered with no canvas", async () => {
    const observation = await adapter.open(session);
    expect(observation.renderingTechnology).toBe("dom");
    expect(observation.canvases).toHaveLength(0);
    expect(observation.loadState).toBe("ready");
    expect(observation.gameId).toBe("magic-campus");
  });

  it("reports an anonymous session before login", async () => {
    await adapter.open(session);
    expect(await adapter.readAuthState(session)).toBe("anonymous");
  });
});

describe("authentication", () => {
  it("reports failure without claiming success", async () => {
    await adapter.open(session);
    const result = await adapter.login(session, { username: "wrong", password: "wrong" });
    expect(result.success).toBe(false);
    expect(result.authState).toBe("anonymous");
    expect(result.notice).toContain("Sai tên tài khoản");
  });

  it("detects a successful sign-in from the page's own greeting", async () => {
    await adapter.open(session);
    const result = await adapter.login(session, { username: "fixture-user", password: "fixture-pass" });
    expect(result.success).toBe(true);
    expect(result.authState).toBe("authenticated");
  });

  it("is a no-op when already authenticated", async () => {
    const result = await adapter.login(session, { username: "ignored", password: "ignored" });
    expect(result.success).toBe(true);
  });
});

describe("portal that renders late", () => {
  /**
   * Regression: a restored session made the portal render a signed-in card,
   * but the auth state was read before the SPA had rendered anything, so the
   * adapter decided it was anonymous and then failed looking for a login form.
   */
  const slowAdapter = (query: string): MagicCampusAdapter =>
    new MagicCampusAdapter({
      portalUrl: fixtures.url(`/portal-slow-page.html${query}`),
      clientUrl: fixtures.url("/client-page.html"),
      clientSettleMs: 100,
    });

  it("waits for the account card before reading the auth state", async () => {
    const adapter = slowAdapter("?auth=1");
    await adapter.openLogin(session);
    expect(await adapter.readAuthState(session)).toBe("authenticated");
  });

  it("reports an already-signed-in account as success, not a missing form", async () => {
    const adapter = slowAdapter("?auth=1");
    await adapter.openLogin(session);
    const result = await adapter.authenticate(session, { username: "ignored", password: "ignored" });
    expect(result.success).toBe(true);
    expect(result.notice).toBeNull();
  });

  it("still finds the form when the late render is anonymous", async () => {
    const adapter = slowAdapter("?auth=0");
    await adapter.openLogin(session);
    expect(await adapter.readAuthState(session)).toBe("anonymous");
  });
});

describe("client observation", () => {
  it("detects the WebGL2 canvas stage", async () => {
    const observation = await adapter.openClient(session);
    expect(observation.canvases).toHaveLength(1);
    expect(observation.canvases[0]?.contextType).toBe("webgl2");
    expect(observation.renderingTechnology).toBe("webgl2");
  });

  it("identifies the game area as the canvas bounds", async () => {
    const observation = await adapter.observe(session);
    expect(observation.gameArea).toEqual({ x: 0, y: 0, width: 1600, height: 900 });
  });

  it("describes both UI layer roots and which one is populated", async () => {
    const layers = await adapter.inspectUiLayers(session);
    expect(layers.map((layer) => layer.root)).toEqual(["#ui", "#stage"]);
    expect(layers.every((layer) => layer.present)).toBe(true);

    const ui = layers.find((layer) => layer.root === "#ui");
    expect(ui?.populated).toBe(true);
    expect(ui?.rootPointerEvents).toBe("none");
    expect(ui?.activeScreen).toBe("cs-screen");
    expect(ui?.designSize).toEqual({ width: 900, height: 570 });
    expect(ui?.scale).toBeCloseTo(1.5, 3);
    expect(ui?.interactiveElements).toBe(2);

    expect(layers.find((layer) => layer.root === "#stage")?.populated).toBe(false);
  });

  it("notes the hybrid rendering and the virtual UI coordinate space", async () => {
    const observation = await adapter.observe(session);
    const notes = observation.notes.join(" ");
    expect(notes).toContain("Hybrid rendering");
    expect(notes).toContain("virtual space");
    expect(notes).toContain("never hardcoded");
  });

  it("recognises the character-creation screen as a blocker for in-game views", async () => {
    const observation = await adapter.observe(session);
    expect(observation.notes.join(" ")).toContain("character-creation screen");
  });

  it("finds the UI screen as a click-intercepting overlay", async () => {
    const observation = await adapter.observe(session);
    expect(observation.overlays.some((overlay) => overlay.selector.includes("cs-screen"))).toBe(true);
  });
});

describe("entering the world", () => {
  it("returns null when there is nothing to enter with", async () => {
    await adapter.open(session);
    expect(await adapter.enterWorld(session)).toBeNull();
  });

  it("enters the world view and observes the in-game HUD", async () => {
    await adapter.openClient(session);
    const observation = await adapter.enterWorld(session);

    expect(observation).not.toBeNull();
    expect(observation?.renderingTechnology).toBe("webgl2");
    expect(observation?.notes.join(" ")).toContain("In-game HUD is present");
  });

  it("reports the HUD layer as the populated one once in-game", async () => {
    const layers = await adapter.inspectUiLayers(session);
    expect(layers.find((layer) => layer.root === "#ui")?.populated).toBe(false);
    const stage = layers.find((layer) => layer.root === "#stage");
    expect(stage?.populated).toBe(true);
    expect(stage?.interactiveElements).toBeGreaterThan(0);
  });
});

describe("captureViews", () => {
  it("captures viewport, full page and each visible canvas", async () => {
    await adapter.openClient(session);
    const shots = await adapter.captureViews(session, "test-client");
    expect(shots.map((shot) => shot.kind)).toEqual(["viewport", "full-page", "element"]);
    expect(shots.every((shot) => shot.byteSize > 0)).toBe(true);
  });

  it("captures only viewport and full page when there is no canvas", async () => {
    await adapter.open(session);
    const shots = await adapter.captureViews(session, "test-portal");
    expect(shots.map((shot) => shot.kind)).toEqual(["viewport", "full-page"]);
  });
});

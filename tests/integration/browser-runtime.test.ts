import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BrowserRuntimeError,
  PlaywrightBrowserRuntime,
  inspectCanvases,
  probeEnvironment,
  scanOverlays,
} from "@gamepilot/browser-runtime";
import type { BrowserSession } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-test-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 20_000 });
  await runtime.launch();
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

const withSession = async (fn: (session: BrowserSession) => Promise<void>): Promise<void> => {
  const session = await runtime.createSession();
  try {
    await fn(session);
  } finally {
    await session.close();
  }
};

describe("launch and shutdown", () => {
  it("reports launched state", () => {
    expect(runtime.isLaunched).toBe(true);
  });

  it("is idempotent on launch", async () => {
    await runtime.launch();
    expect(runtime.isLaunched).toBe(true);
  });

  it("refuses to create a session before launching", async () => {
    const cold = new PlaywrightBrowserRuntime({ headless: true, artifactsDir });
    await expect(cold.createSession()).rejects.toBeInstanceOf(BrowserRuntimeError);
  });

  it("closes cleanly even when never launched", async () => {
    const cold = new PlaywrightBrowserRuntime({ headless: true, artifactsDir });
    await expect(cold.close()).resolves.toBeUndefined();
  });

  it("shuts down and reports it", async () => {
    const temporary = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 20_000 });
    await temporary.launch();
    await temporary.createSession();
    expect(temporary.isLaunched).toBe(true);
    await temporary.close();
    expect(temporary.isLaunched).toBe(false);
    // Closing twice must not throw.
    await expect(temporary.close()).resolves.toBeUndefined();
  });

  it("gives each session an isolated context", async () => {
    const a = await runtime.createSession();
    const b = await runtime.createSession();
    try {
      expect(a.id).not.toBe(b.id);
      await a.navigate(fixtures.url("/dom-page.html"));
      await b.navigate(fixtures.url("/dom-page.html"));
      await a.evaluate(() => localStorage.setItem("gamepilot-isolation", "a"));
      expect(await b.evaluate(() => localStorage.getItem("gamepilot-isolation"))).toBeNull();
    } finally {
      await a.close();
      await b.close();
    }
  });
});

describe("navigation", () => {
  it("reports status, title and no redirect", async () => {
    await withSession(async (session) => {
      const result = await session.navigate(fixtures.url("/dom-page.html"));
      expect(result.httpStatus).toBe(200);
      expect(result.title).toBe("Fixture: DOM Page");
      expect(result.redirected).toBe(false);
      expect(result.finalUrl).toBe(fixtures.url("/dom-page.html"));
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  it("detects a redirect", async () => {
    await withSession(async (session) => {
      const result = await session.navigate(fixtures.url("/redirect-me"));
      expect(result.redirected).toBe(true);
      expect(result.finalUrl).toBe(fixtures.url("/canvas-page.html"));
    });
  });

  it("surfaces a navigation failure instead of swallowing it", async () => {
    await withSession(async (session) => {
      await expect(session.navigate("http://127.0.0.1:1/unreachable")).rejects.toThrow();
    });
  });
});

describe("viewport detection", () => {
  it("reads the configured viewport from the page", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/dom-page.html"));
      const viewport = await session.viewport();
      expect(viewport.width).toBe(1600);
      expect(viewport.height).toBe(900);
      expect(viewport.devicePixelRatio).toBe(1);
    });
  });

  it("honours a per-session viewport override", async () => {
    const session = await runtime.createSession({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2 });
    try {
      await session.navigate(fixtures.url("/dom-page.html"));
      const viewport = await session.viewport();
      expect(viewport.width).toBe(1024);
      expect(viewport.height).toBe(768);
      expect(viewport.devicePixelRatio).toBe(2);
    } finally {
      await session.close();
    }
  });
});

describe("canvas detection", () => {
  it("finds visible canvases and skips hidden ones by default", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const { canvases } = await inspectCanvases(session);
      expect(canvases).toHaveLength(1);
      const [stage] = canvases;
      expect(stage?.id).toBe("stage");
      expect(stage?.visible).toBe(true);
    });
  });

  it("includes hidden canvases on request", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const { canvases } = await inspectCanvases(session, { includeHidden: true });
      expect(canvases.length).toBeGreaterThan(1);
      expect(canvases.some((canvas) => !canvas.visible)).toBe(true);
    });
  });

  it("records the backing store, CSS box and position separately", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const [stage] = (await inspectCanvases(session)).canvases;
      expect(stage).toBeDefined();
      expect(stage?.width).toBe(800);
      expect(stage?.height).toBe(600);
      expect(stage?.cssWidth).toBe(400);
      expect(stage?.cssHeight).toBe(300);
      expect(stage?.bounds.x).toBe(40);
      expect(stage?.bounds.y).toBe(30);
    });
  });

  it("flags the coordinate scaling mismatch", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const [stage] = (await inspectCanvases(session)).canvases;
      expect(stage?.scaleX).toBe(2);
      expect(stage?.scaleY).toBe(2);
      expect(stage?.hasCoordinateScaling).toBe(true);
    });
  });

  it("observes the context type from the page's own getContext call", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const [stage] = (await inspectCanvases(session)).canvases;
      expect(stage?.contextType).toBe("2d");
      expect(stage?.contextEvidence).toBe("observed-getContext");
    });
  });

  it("reports no canvases on a DOM-only page rather than guessing", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/dom-page.html"));
      const inspection = await inspectCanvases(session);
      expect(inspection.canvases).toHaveLength(0);
      expect(inspection.iframes).toHaveLength(1);
      expect(inspection.iframes[0]?.sameOrigin).toBe(true);
    });
  });

  it("produces a usable selector for each canvas", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const [stage] = (await inspectCanvases(session)).canvases;
      expect(stage).toBeDefined();
      expect(await session.count(stage!.selector)).toBeGreaterThan(0);
    });
  });
});

describe("screenshot capture", () => {
  it("writes a viewport screenshot with metadata", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const shot = await session.screenshot({ name: "test viewport", kind: "viewport" });
      expect(shot.kind).toBe("viewport");
      expect(shot.path).toContain("test-viewport__");
      expect(shot.path.endsWith(".png")).toBe(true);
      expect(shot.byteSize).toBeGreaterThan(0);
      expect((await stat(shot.path)).size).toBe(shot.byteSize);
      expect(shot.viewport.width).toBe(1600);
      expect(Date.parse(shot.capturedAt)).not.toBeNaN();
    });
  });

  it("captures full-page and element screenshots", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const full = await session.screenshot({ name: "test-full", kind: "full-page" });
      const element = await session.screenshot({ name: "test-canvas", kind: "element", selector: "#stage" });
      expect(full.kind).toBe("full-page");
      expect(element.kind).toBe("element");
      expect(element.clip).toEqual({ x: 40, y: 30, width: 400, height: 300 });
    });
  });

  it("rejects an element screenshot with no selector", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      await expect(session.screenshot({ name: "bad", kind: "element" })).rejects.toThrow(/selector/);
    });
  });

  it("gives each capture a distinct timestamped file", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const first = await session.screenshot({ name: "repeat", kind: "viewport" });
      const second = await session.screenshot({ name: "repeat", kind: "viewport" });
      expect(first.path).not.toBe(second.path);
      const files = await readdir(join(artifactsDir, "screenshots"));
      expect(files.filter((file) => file.startsWith("repeat__"))).toHaveLength(2);
    });
  });
});

describe("diagnostics collection", () => {
  it("collects console messages, page errors and failed requests", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/dom-page.html"), "networkidle");
      await session.wait(500);
      const diagnostics = session.diagnostics();

      expect(diagnostics.console.some((entry) => entry.text.includes("fixture warning"))).toBe(true);
      expect(diagnostics.pageErrors.some((entry) => entry.message.includes("fixture page error"))).toBe(true);
      expect(diagnostics.failedRequests.some((entry) => entry.status === 404)).toBe(true);
    });
  });

  it("redacts secrets out of collected console text", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/dom-page.html"));
      await session.evaluate(() => {
        console.log("login attempt password=supersecretvalue token=abcdef123456");
      });
      await session.wait(200);
      const joined = session.diagnostics().console.map((entry) => entry.text).join(" ");
      expect(joined).not.toContain("supersecretvalue");
      expect(joined).toContain("[REDACTED]");
    });
  });

  it("clears diagnostics on request", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/dom-page.html"), "networkidle");
      await session.wait(300);
      expect(session.diagnostics().console.length).toBeGreaterThan(0);
      session.clearDiagnostics();
      expect(session.diagnostics()).toEqual({ console: [], pageErrors: [], failedRequests: [] });
    });
  });
});

describe("environment and overlays", () => {
  it("probes browser capabilities without touching page canvases", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const environment = await probeEnvironment(session);
      expect(environment.userAgent).toContain("Chrome");
      expect(typeof environment.webgl2Supported).toBe("boolean");
      expect(environment.hardwareConcurrency).toBeGreaterThan(0);
      // The page's own canvas must still report the context the page requested.
      const [stage] = (await inspectCanvases(session)).canvases;
      expect(stage?.contextType).toBe("2d");
    });
  });

  it("finds overlays that would intercept clicks", async () => {
    await withSession(async (session) => {
      await session.navigate(fixtures.url("/canvas-page.html"));
      const overlays = await scanOverlays(session, { minViewportFraction: 0.01 });
      expect(overlays.some((overlay) => overlay.selector === "#hud")).toBe(true);
    });
  });
});

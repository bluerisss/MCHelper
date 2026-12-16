import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ClickSafetyError,
  PlaywrightBrowserRuntime,
  executeClick,
  planClick,
  probeHitTarget,
  resetConsumedPlans,
} from "@gamepilot/browser-runtime";
import type { BrowserSession } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;
let session: BrowserSession;

/** Matches the fixture's canvas box: 400x300 at (40, 30). */
const CANVAS_RECT = { x: 40, y: 30, width: 400, height: 300 };
const CANVAS_CENTRE = { x: 240, y: 180 };

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-click-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 20_000 });
  await runtime.launch();
  session = await runtime.createSession();
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  resetConsumedPlans();
  await session.navigate(fixtures.url("/canvas-page.html"));
});

const clickCount = (): Promise<string> =>
  session.evaluate(() => document.getElementById("log")?.textContent ?? "");

describe("dry-run click planning", () => {
  it("captures a before shot and a preview without clicking", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "dry-run", target: CANVAS_RECT });

    expect(plan.allowed).toBe(true);
    expect(plan.validation.ok).toBe(true);
    expect(plan.before.path).toContain("dry-run-before__");
    expect(plan.preview.path).toContain("dry-run-dryrun__");
    expect(await clickCount()).toBe("no clicks");
  });

  it("removes the preview marker from the page afterwards", async () => {
    await planClick(session, { point: CANVAS_CENTRE, label: "marker", target: CANVAS_RECT });
    expect(await session.count("#__gamepilot_click_marker__")).toBe(0);
  });

  it("changes the rendered preview, proving the marker is drawn", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "visual", target: CANVAS_RECT });
    expect(plan.preview.byteSize).not.toBe(plan.before.byteSize);
  });

  it("records what the click would actually hit", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "hit", target: CANVAS_RECT });
    expect(plan.hitTarget?.isCanvas).toBe(true);
    expect(plan.hitTarget?.id).toBe("stage");
  });

  it("identifies an overlay sitting above the target", async () => {
    const target = await probeHitTarget(session, { x: 300, y: 20 });
    expect(target?.id).toBe("hud");
    expect(target?.isCanvas).toBe(false);
  });

  it("captures the page signature before interaction", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "signature", target: CANVAS_RECT });
    expect(plan.signatureBefore.canvasCount).toBe(2);
    expect(plan.signatureBefore.title).toBe("Fixture: Canvas Game");
  });
});

describe("coordinate rejection", () => {
  it("marks a plan outside the viewport as not allowed", async () => {
    const plan = await planClick(session, { point: { x: 99_999, y: 10 }, label: "offscreen" });
    expect(plan.allowed).toBe(false);
    if (!plan.validation.ok) expect(plan.validation.reason).toBe("outside-viewport");
  });

  it("marks a plan outside the declared target as not allowed", async () => {
    const plan = await planClick(session, { point: { x: 1000, y: 800 }, label: "off-target", target: CANVAS_RECT });
    expect(plan.allowed).toBe(false);
    if (!plan.validation.ok) expect(plan.validation.reason).toBe("outside-target");
  });

  it("still produces artifacts for a rejected plan so it can be reviewed", async () => {
    const plan = await planClick(session, { point: { x: 1000, y: 800 }, label: "rejected", target: CANVAS_RECT });
    expect(plan.before.byteSize).toBeGreaterThan(0);
    expect(plan.preview.byteSize).toBeGreaterThan(0);
  });
});

describe("executeClick safety", () => {
  it("refuses without explicit confirmation", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "unconfirmed", target: CANVAS_RECT });
    await expect(
      executeClick(session, plan, { confirmed: false, authorizedBy: "tester" }),
    ).rejects.toBeInstanceOf(ClickSafetyError);
    expect(await clickCount()).toBe("no clicks");
  });

  it("refuses without a recorded authorizer", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "unattributed", target: CANVAS_RECT });
    await expect(executeClick(session, plan, { confirmed: true, authorizedBy: "   " })).rejects.toBeInstanceOf(
      ClickSafetyError,
    );
    expect(await clickCount()).toBe("no clicks");
  });

  it("refuses a plan that failed validation", async () => {
    const plan = await planClick(session, { point: { x: -5, y: -5 }, label: "invalid" });
    await expect(executeClick(session, plan, { confirmed: true, authorizedBy: "tester" })).rejects.toBeInstanceOf(
      ClickSafetyError,
    );
    expect(await clickCount()).toBe("no clicks");
  });

  it("performs exactly one click when confirmed", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "confirmed", target: CANVAS_RECT });
    const outcome = await executeClick(session, plan, { confirmed: true, authorizedBy: "tester" }, 200);

    expect(await clickCount()).toBe("clicks: 1");
    expect(outcome.planId).toBe(plan.id);
    expect(outcome.after.path).toContain("confirmed-after__");
    expect(outcome.changed).toBe(true);
    expect(outcome.changes.join(" ")).toContain("textContent changed");
  });

  it("never repeats: a consumed plan cannot be executed again", async () => {
    const plan = await planClick(session, { point: CANVAS_CENTRE, label: "once", target: CANVAS_RECT });
    await executeClick(session, plan, { confirmed: true, authorizedBy: "tester" }, 100);
    await expect(executeClick(session, plan, { confirmed: true, authorizedBy: "tester" }, 100)).rejects.toThrow(
      /already executed/,
    );
    expect(await clickCount()).toBe("clicks: 1");
  });

  it("reports no change when a click lands on inert space", async () => {
    const plan = await planClick(session, { point: { x: 1200, y: 700 }, label: "inert" });
    const outcome = await executeClick(session, plan, { confirmed: true, authorizedBy: "tester" }, 200);
    expect(outcome.changed).toBe(false);
    expect(outcome.changes).toEqual([]);
  });
});

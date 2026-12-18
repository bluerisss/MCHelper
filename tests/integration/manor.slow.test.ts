import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import {
  MagicCampusAdapter,
  ManorTask,
  harvestPlot,
  openCropShop,
  openManor,
  plantCrop,
  readCrops,
  readManor,
  readManorSelection,
  setManorMode,
} from "@gamepilot/adapter-magic-campus";
import type { Account, BrowserSession, TaskContext } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;
let session: BrowserSession;
let adapter: MagicCampusAdapter;

const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const account: Account = { id: "t", label: "t", gameId: "magic-campus", server: "S1", enabled: true };

interface Probe {
  planted: { slot: number; crop: string }[];
  harvested: number[];
  shopOpens: number;
  plots: { slot: number; state: string; crop: string | null; until: number | null }[];
  stamina: number;
}
const probe = (): Promise<Probe> =>
  session.evaluate(() => {
    const f = (window as unknown as { __fixture: Probe }).__fixture;
    return { planted: f.planted, harvested: f.harvested, shopOpens: f.shopOpens, plots: f.plots, stamina: f.stamina };
  });

const setPlot = (slot: number, patch: Record<string, unknown>): Promise<void> =>
  session.evaluate((args: { slot: number; patch: Record<string, unknown> }) => {
    (window as unknown as { __fixture: { setPlot(s: number, p: Record<string, unknown>): void } }).__fixture.setPlot(
      args.slot,
      args.patch,
    );
  }, { slot, patch });

const setStamina = (value: number): Promise<void> =>
  session.evaluate((v: number) => {
    (window as unknown as { __fixture: { setStamina(n: number): void } }).__fixture.setStamina(v);
  }, value);

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-manor-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 15_000 });
  await runtime.launch();
  session = await runtime.createSession();
  adapter = new MagicCampusAdapter({
    portalUrl: fixtures.url("/portal-page.html"),
    clientUrl: fixtures.url("/manor-page.html"),
    clientSettleMs: 50,
  });
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await session.navigate(fixtures.url("/manor-page.html"));
});

const context = (crops: readonly string[], maxPlots?: number, dryRun = false): TaskContext => ({
  account,
  session,
  logger: silentLogger,
  dryRun,
  options: { crops, ...(maxPlots === undefined ? {} : { maxPlots }) },
});

describe("readManorSelection", () => {
  it("defaults to nothing rather than everything", () => {
    expect(readManorSelection({}).crops).toEqual([]);
    expect(readManorSelection({ crops: "not-an-array" }).crops).toEqual([]);
  });

  it("treats a missing or invalid limit as no limit", () => {
    expect(readManorSelection({ crops: ["a"] }).maxPlots).toBeNull();
    expect(readManorSelection({ crops: ["a"], maxPlots: 0 }).maxPlots).toBeNull();
    expect(readManorSelection({ crops: ["a"], maxPlots: -3 }).maxPlots).toBeNull();
    expect(readManorSelection({ crops: ["a"], maxPlots: 2.5 }).maxPlots).toBeNull();
  });

  it("keeps a positive integer limit", () => {
    expect(readManorSelection({ crops: ["a"], maxPlots: 2 }).maxPlots).toBe(2);
  });
});

describe("opening the manor", () => {
  it("opens in place and waits for the plots to paint", async () => {
    // The scene renders a beat after the window, as the real one does.
    expect(await openManor(session)).toBe(true);
    expect((await readManor(session)).plots.length).toBeGreaterThan(0);
  });

  it("is idempotent", async () => {
    await openManor(session);
    expect(await openManor(session)).toBe(true);
  });

  it("reports a closed manor rather than guessing", async () => {
    expect(await readManor(session)).toMatchObject({ open: false, plots: [] });
  });

  it("reads stamina and manor level", async () => {
    await openManor(session);
    const state = await readManor(session);
    expect(state.stamina).toEqual({ current: 450, max: 450 });
    expect(state.manorLevel).toBe(1);
  });

  it("classifies every plot state", async () => {
    await openManor(session);
    await setPlot(2, { state: "ripe", crop: "Nham Quái Thường" });
    await setPlot(3, { state: "cooling", crop: "Tinh Thụ Thường", until: Date.now() + 600_000 });

    const plots = (await readManor(session)).plots;
    expect(plots.find((plot) => plot.slot === 1)?.state).toBe("empty");
    expect(plots.find((plot) => plot.slot === 2)?.state).toBe("ripe");
    expect(plots.find((plot) => plot.slot === 3)?.state).toBe("cooling");
    expect(plots.find((plot) => plot.slot === 5)?.state).toBe("locked");
  });

  it("reads the replant deadline of a cooling plot", async () => {
    await openManor(session);
    const until = Date.now() + 600_000;
    await setPlot(1, { state: "cooling", crop: "x", until });
    const plot = (await readManor(session)).plots.find((entry) => entry.slot === 1);
    expect(plot?.readyAt).toBe(until);
  });
});

describe("the crop shop", () => {
  it("lists crops with price, yield and growth time", async () => {
    await openManor(session);
    await openCropShop(session);
    const crops = await readCrops(session);

    expect(crops).toHaveLength(4);
    expect(crops[0]).toMatchObject({
      name: "Nham Quái Thường",
      price: 10_000,
      yield: 100,
      growthMinutes: 60,
      rare: false,
    });
    expect(crops.find((crop) => crop.name === "Nham Quái Hiếm")).toMatchObject({ rare: true, yield: 50 });
  });

  it("will not open when every plot is busy - it opens onto a free plot", async () => {
    await openManor(session);
    for (const slot of [1, 2, 3, 4]) await setPlot(slot, { state: "ripe", crop: "x" });
    expect(await openCropShop(session)).toBe(false);
    expect(await readCrops(session)).toEqual([]);
  });

  it("plants into the plot the game chose, and says which", async () => {
    await openManor(session);
    const outcome = await plantCrop(session, "Tinh Thụ Thường");

    expect(outcome.planted).toBe(true);
    expect(outcome.slot).toBe(1);
    expect((await probe()).planted).toEqual([{ slot: 1, crop: "Tinh Thụ Thường" }]);
  });

  it("reports a crop the shop does not stock", async () => {
    await openManor(session);
    const outcome = await plantCrop(session, "Không Có Cây Này");
    expect(outcome.planted).toBe(false);
    expect(outcome.reason).toContain("không có");
  });
});

describe("harvesting", () => {
  it("harvests a ripe plot and leaves it cooling", async () => {
    await openManor(session);
    await setPlot(1, { state: "ripe", crop: "Nham Quái Thường" });

    expect(await harvestPlot(session, 1)).toBe(true);
    expect((await probe()).harvested).toEqual([1]);
    expect((await readManor(session)).plots.find((plot) => plot.slot === 1)?.state).toBe("cooling");
  });

  it("refuses a plot that is not ripe", async () => {
    await openManor(session);
    expect(await harvestPlot(session, 1)).toBe(false);
  });

  it("switches mode rather than assuming it", async () => {
    await openManor(session);
    await setManorMode(session, "Nuôi trồng");
    await setPlot(1, { state: "ripe", crop: "x" });
    expect(await harvestPlot(session, 1)).toBe(true);
  });
});

describe("ManorTask", () => {
  it("declares no real daily cap, and a 90 minute pace", () => {
    const task = new ManorTask({ adapter });
    expect(task.minIntervalMs).toBe(90 * 60 * 1000);
    expect(task.configurable).toBe(true);
    expect(task.optionsSchema.limit?.key).toBe("maxPlots");
  });

  it("does nothing when no crop is chosen", async () => {
    const result = await new ManorTask({ adapter }).run(context([]));
    expect(result.outcome).toBe("skipped");
    expect((await probe()).planted).toEqual([]);
  });

  it("plants every free plot by default", async () => {
    const result = await new ManorTask({ adapter }).run(context(["Nham Quái Thường"]));
    expect(result.outcome).toBe("performed");
    expect((await probe()).planted).toHaveLength(4);
  });

  it("honours the plot limit", async () => {
    const result = await new ManorTask({ adapter }).run(context(["Nham Quái Thường"], 2));
    expect((await probe()).planted).toHaveLength(2);
    expect(result.detail).toContain("giới hạn 2");
  });

  it("spreads several chosen crops across the plots", async () => {
    await new ManorTask({ adapter }).run(context(["Nham Quái Thường", "Tinh Thụ Thường"]));
    const names = (await probe()).planted.map((entry) => entry.crop);
    expect(new Set(names)).toEqual(new Set(["Nham Quái Thường", "Tinh Thụ Thường"]));
  });

  it("harvests what it just planted - a crop ripens immediately", async () => {
    await new ManorTask({ adapter }).run(context(["Nham Quái Thường"]));

    const seen = await probe();
    expect(seen.planted).toHaveLength(4);
    // Every plot planted this pass must also have been taken this pass.
    expect([...seen.harvested].sort()).toEqual([1, 2, 3, 4]);
    expect(seen.plots.filter((plot) => plot.state === "ripe")).toHaveLength(0);
  });

  it("leaves every worked plot on its replant timer, not standing ripe", async () => {
    await new ManorTask({ adapter }).run(context(["Nham Quái Thường"], 2));
    // The task closes the manor when it is done, so read the fixture's own
    // state rather than the now-absent window.
    const worked = (await probe()).plots.filter(
      (plot) => plot.state !== "locked" && plot.state !== "empty",
    );

    expect(worked).toHaveLength(2);
    expect(worked.every((plot) => plot.state === "cooling")).toBe(true);
    expect(worked.every((plot) => plot.until !== null)).toBe(true);
  });

  it("never promises a retry sooner than its own interval", async () => {
    const task = new ManorTask({ adapter });
    const result = await task.run(context(["Nham Quái Thường"]));
    // Plots clear in 60 minutes but the runner only calls back after 90.
    expect(result.cooldownMs).toBeGreaterThanOrEqual(task.minIntervalMs);
  });

  it("harvests before planting, so the cleared plot can be reused", async () => {
    await openManor(session);
    await setPlot(1, { state: "ripe", crop: "Nham Quái Thường" });
    const result = await new ManorTask({ adapter }).run(context(["Tinh Thụ Thường"]));

    const seen = await probe();
    expect(seen.harvested).toContain(1);
    expect(result.detail).toContain("thu");
    expect(result.detail).toContain("trồng");
  });

  it("skips when stamina is spent, rather than clicking at nothing", async () => {
    await openManor(session);
    await setStamina(0);
    const result = await new ManorTask({ adapter }).run(context(["Nham Quái Thường"]));

    expect(result.outcome).toBe("skipped");
    expect(result.detail).toContain("lực hành động");
    expect((await probe()).planted).toEqual([]);
  });

  it("waits for the soonest plot rather than a fixed interval", async () => {
    await openManor(session);
    const until = Date.now() + 10 * 60 * 1000;
    for (const slot of [1, 2, 3, 4]) await setPlot(slot, { state: "cooling", crop: "x", until });

    const result = await new ManorTask({ adapter }).probe(context(["Nham Quái Thường"]));
    expect(result.ready).toBe(false);
    expect(result.reason).toContain("chờ trồng lại");
    // Roughly ten minutes, not the full ninety.
    expect(result.cooldownMs).toBeLessThan(11 * 60 * 1000);
  });

  it("is ready when anything is ripe or empty", async () => {
    await openManor(session);
    for (const slot of [1, 2, 3, 4]) await setPlot(slot, { state: "cooling", crop: "x", until: Date.now() + 600_000 });
    await setPlot(2, { state: "ripe", crop: "x", until: null });

    const result = await new ManorTask({ adapter }).probe(context(["Nham Quái Thường"]));
    expect(result.ready).toBe(true);
    expect(result.reason).toContain("chín");
  });

  it("never reports itself finished for the day - the cap is a timer", async () => {
    await openManor(session);
    for (const slot of [1, 2, 3, 4]) await setPlot(slot, { state: "cooling", crop: "x", until: Date.now() + 600_000 });
    const result = await new ManorTask({ adapter }).probe(context(["Nham Quái Thường"]));
    expect(result.exhausted).toBeUndefined();
  });
});

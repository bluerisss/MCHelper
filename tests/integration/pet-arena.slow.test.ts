import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaywrightBrowserRuntime, resetConsumedPlans } from "@gamepilot/browser-runtime";
import {
  MagicCampusAdapter,
  PetArenaTask,
  chooseOpponent,
  closeArenaPanel,
  openArenaPanel,
  readArenaPanel,
  scrollOpponentIntoView,
  type ArenaOpponent,
} from "@gamepilot/adapter-magic-campus";
import { FileTaskStateStore, runTaskOnce } from "@gamepilot/scheduler";
import type { Account, BrowserSession, TaskContext } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;
let session: BrowserSession;
let adapter: MagicCampusAdapter;

const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const account: Account = { id: "test", label: "test", gameId: "magic-campus", server: "S1", enabled: true };

const fights = (): Promise<string[]> =>
  session.evaluate(() => (window as unknown as { __fixtureFights?: string[] }).__fixtureFights ?? []);

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-arena-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 20_000 });
  await runtime.launch();
  session = await runtime.createSession();
  adapter = new MagicCampusAdapter({
    portalUrl: fixtures.url("/portal-page.html"),
    clientUrl: fixtures.url("/arena-page.html"),
    clientSettleMs: 50,
  });
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  resetConsumedPlans();
});

const openArena = async (query = ""): Promise<void> => {
  await session.navigate(fixtures.url(`/arena-page.html${query}`));
  await openArenaPanel(session);
};

describe("readArenaPanel", () => {
  it("reports a closed panel rather than guessing", async () => {
    await session.navigate(fixtures.url("/arena-page.html"));
    const panel = await readArenaPanel(session);
    expect(panel.open).toBe(false);
    expect(panel.attemptsUsed).toBeNull();
  });

  it("reads the game's own attempt counter", async () => {
    await openArena("?attempts=7&limit=20");
    const panel = await readArenaPanel(session);
    expect(panel.attemptsUsed).toBe(7);
    expect(panel.attemptsLimit).toBe(20);
  });

  it("parses the cooldown clock into milliseconds", async () => {
    await openArena("?cooldown=09:46");
    expect((await readArenaPanel(session)).cooldownMs).toBe(586_000);
  });

  it("reports zero cooldown as ready", async () => {
    await openArena("?cooldown=00:00");
    expect((await readArenaPanel(session)).cooldownMs).toBe(0);
  });

  it("reads points and rank", async () => {
    await openArena();
    const panel = await readArenaPanel(session);
    expect(panel.points).toBe(506);
    expect(panel.rank).toBe(237);
  });

  it("reconstructs opponent rows from a flat cell grid", async () => {
    await openArena();
    const panel = await readArenaPanel(session);
    expect(panel.opponents).toHaveLength(30);
    expect(panel.opponents[0]).toMatchObject({ rank: 1, teamName: "pokez", ownerName: "[60]Meizz", winRate: 84 });
    expect(panel.opponents[2]).toMatchObject({ ownerName: "[50]TiểuNhị", winRate: 24 });
  });

  it("marks rows scrolled out of the list as not in the viewport", async () => {
    // Regression: the first live run chose the bottom-ranked team, whose
    // button sits far below the fold, and the click plan hit nothing.
    await openArena();
    const panel = await readArenaPanel(session);
    expect(panel.opponents[0]?.inViewport).toBe(true);
    expect(panel.opponents.at(-1)?.inViewport).toBe(false);
  });

  it("scrolls an off-screen opponent into view and refreshes its box", async () => {
    await openArena();
    const panel = await readArenaPanel(session);
    const last = panel.opponents.at(-1)!;
    expect(last.inViewport).toBe(false);

    const refreshed = await scrollOpponentIntoView(session, last);
    expect(refreshed).not.toBeNull();
    expect(refreshed?.inViewport).toBe(true);
    expect(refreshed?.ownerName).toBe(last.ownerName);
    expect(refreshed?.buttonBounds.y).not.toBe(last.buttonBounds.y);
  });

  it("gives every opponent a usable button box", async () => {
    await openArena();
    const panel = await readArenaPanel(session);
    expect(panel.opponents.every((opponent) => opponent.buttonBounds.width > 0)).toBe(true);
  });

  it("reads the battle log newest first", async () => {
    await openArena();
    expect((await readArenaPanel(session)).recentLog[0]).toContain("Acala");
  });
});

describe("chooseOpponent", () => {
  const opponent = (rank: number, winRate: number | null): ArenaOpponent => ({
    rank,
    teamName: `team-${String(rank)}`,
    ownerName: `owner-${String(rank)}`,
    winRate,
    buttonBounds: { x: 0, y: 0, width: 10, height: 10 },
    buttonIndex: rank,
    inViewport: true,
  });

  it("defaults to the bottom of the ladder", () => {
    const chosen = chooseOpponent([opponent(1, 84), opponent(2, 24), opponent(9, 55)]);
    expect(chosen?.rank).toBe(9);
  });

  it("can target the weakest listed team instead", () => {
    const chosen = chooseOpponent([opponent(1, 84), opponent(2, 24), opponent(9, 55)], "lowest-win-rate");
    expect(chosen?.winRate).toBe(24);
  });

  it("can target the top of the ladder instead", () => {
    const chosen = chooseOpponent([opponent(5, 10), opponent(1, 90)], "highest-rank");
    expect(chosen?.rank).toBe(1);
  });

  it("can target the bottom of the ladder", () => {
    const chosen = chooseOpponent([opponent(5, 10), opponent(1, 90)], "lowest-rank");
    expect(chosen?.rank).toBe(5);
  });

  it("returns null when there is nobody to fight", () => {
    expect(chooseOpponent([])).toBeNull();
  });

  it("falls back to the first entry when no win rates are shown", () => {
    const chosen = chooseOpponent([opponent(1, null), opponent(2, null)], "lowest-win-rate");
    expect(chosen?.rank).toBe(1);
  });

  it("ignores rows whose button has no box", () => {
    const hidden: ArenaOpponent = { ...opponent(9, 1), buttonBounds: { x: 0, y: 0, width: 0, height: 0 } };
    expect(chooseOpponent([hidden, opponent(1, 50)])?.rank).toBe(1);
  });
});

describe("PetArenaTask", () => {
  const limits = { dailyLimit: 20, minIntervalMs: 600_000 };

  const context = (dryRun = false): TaskContext => ({ account, session, logger: silentLogger, dryRun, options: {} });

  const freshStore = async (): Promise<FileTaskStateStore> => {
    const store = new FileTaskStateStore(join(artifactsDir, `${String(Math.random())}.json`));
    await store.load();
    return store;
  };

  it("declares the limits the game itself enforces", () => {
    const task = new PetArenaTask({ adapter });
    expect(task.dailyLimit).toBe(20);
    expect(task.minIntervalMs).toBe(10 * 60 * 1000);
  });

  it("probes ready when the cooldown is clear", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00&attempts=1"));
    const probe = await new PetArenaTask({ adapter }).probe(context());
    expect(probe.ready).toBe(true);
    expect(probe.usedToday).toBe(1);
    expect(probe.limitToday).toBe(20);
  });

  it("refuses while the game's cooldown is running", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=05:00"));
    const probe = await new PetArenaTask({ adapter }).probe(context());
    expect(probe.ready).toBe(false);
    expect(probe.reason).toContain("cooldown");
    expect(probe.cooldownMs).toBe(300_000);
  });

  it("refuses when the game says the allowance is spent, and calls it final", async () => {
    await session.navigate(fixtures.url("/arena-page.html?attempts=20&limit=20&cooldown=00:00"));
    const probe = await new PetArenaTask({ adapter }).probe(context());
    expect(probe.ready).toBe(false);
    expect(probe.reason).toContain("hết lượt");
    // Not a cooldown: waiting will not help before midnight.
    expect(probe.exhausted).toBe(true);
  });

  it("treats a live cooldown as temporary, not as finished", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=05:00"));
    const probe = await new PetArenaTask({ adapter }).probe(context());
    expect(probe.ready).toBe(false);
    expect(probe.exhausted).toBeUndefined();
    expect(probe.cooldownMs).toBe(300_000);
  });

  it("performs one challenge and confirms the counter moved", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00&attempts=1"));
    const result = await new PetArenaTask({ adapter }).run(context());

    expect(result.outcome).toBe("performed");
    expect(result.before?.["attempts"]).toBe("1/20");
    expect(result.after?.["attempts"]).toBe("2/20");
    expect(result.cooldownMs).toBeGreaterThan(0);
    expect(await fights()).toHaveLength(1);
  });

  it("challenges the bottom-ranked opponent by default, scrolling to reach it", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    const result = await new PetArenaTask({ adapter }).run(context());
    expect(result.outcome).toBe("performed");
    expect((await fights()).at(-1)).toBe("[60]Ariess");
  });

  it("can target the weakest team instead", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    await new PetArenaTask({ adapter, strategy: "lowest-win-rate" }).run(context());
    expect((await fights()).at(-1)).toBe("[50]TiểuNhị");
  });

  it("honours an explicit strategy", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    await new PetArenaTask({ adapter, strategy: "highest-rank" }).run(context());
    expect((await fights()).at(-1)).toBe("[60]Meizz");
  });

  it("never quotes a stale log line as this match's result", async () => {
    // The log lags the counter, so an unchanged line must not be reported as
    // the outcome of the challenge just made.
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    const result = await new PetArenaTask({ adapter }).run(context());
    expect(result.outcome).toBe("performed");
    expect(result.detail).toContain("Ariess");
    expect(result.detail).not.toContain("Acala");
  });

  it("does exactly one challenge per run - never a loop", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    await new PetArenaTask({ adapter }).run(context());
    expect(await fights()).toHaveLength(1);
  });

  it("skips instead of acting when the cooldown is live", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=09:00"));
    const result = await new PetArenaTask({ adapter }).run(context());
    expect(result.outcome).toBe("skipped");
    expect(await fights()).toHaveLength(0);
  });

  it("never acts through the runner in dry-run mode", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    const store = await freshStore();
    const result = await runTaskOnce({
      task: new PetArenaTask({ adapter }),
      context: context(true),
      store,
      limits,
    });
    expect(result.outcome).toBe("skipped");
    expect(await fights()).toHaveLength(0);
  });

  it("consumes local quota only for a real challenge", async () => {
    const store = await freshStore();
    const task = new PetArenaTask({ adapter });

    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    await runTaskOnce({ task, context: context(), store, limits });
    expect(store.get(account.id, task.id).runsToday).toBe(1);

    // Second attempt in the same minute is stopped by the local interval gate.
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    const second = await runTaskOnce({ task, context: context(), store, limits });
    expect(second.outcome).toBe("skipped");
    expect(store.get(account.id, task.id).runsToday).toBe(1);
  });

  it("closes the panel again after a run", async () => {
    await session.navigate(fixtures.url("/arena-page.html?cooldown=00:00"));
    await new PetArenaTask({ adapter }).run(context());
    expect((await readArenaPanel(session)).open).toBe(false);
  });
});

describe("panel open/close", () => {
  it("is idempotent to open", async () => {
    await session.navigate(fixtures.url("/arena-page.html"));
    expect(await openArenaPanel(session)).toBe(true);
    expect(await openArenaPanel(session)).toBe(true);
  });

  it("closes cleanly and is safe to close twice", async () => {
    await openArena();
    await closeArenaPanel(session);
    await closeArenaPanel(session);
    expect((await readArenaPanel(session)).open).toBe(false);
  });
});

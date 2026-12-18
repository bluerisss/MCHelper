import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import {
  DAILY_ROLLS,
  MagicCampusAdapter,
  SecretRealmTask,
  openAutoDialog,
  openSecretRealm,
  readAutoDialog,
  readSecretRealm,
  setAutoCount,
  startAuto,
  stopAuto,
} from "@gamepilot/adapter-magic-campus";
import type { Account, BrowserSession, TaskContext } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;
let session: BrowserSession;
let adapter: MagicCampusAdapter;

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const account: Account = { id: "t", label: "t", gameId: "magic-campus", server: "S1", enabled: true };
const context = (): TaskContext => ({ account, session, logger, dryRun: false, options: {} });

interface Probe {
  dice: number;
  running: boolean;
  remaining: number;
  batches: number;
}
const probe = (): Promise<Probe> =>
  session.evaluate(() => {
    const f = (window as unknown as { __fixture: Probe }).__fixture;
    return { dice: f.dice, running: f.running, remaining: f.remaining, batches: f.batches };
  });

const setDice = (value: number): Promise<void> =>
  session.evaluate((n: number) => {
    (window as unknown as { __fixture: { setDice(v: number): void } }).__fixture.setDice(n);
  }, value);

/** Completes the pending roll without waiting out the real two minutes. */
const tick = async (times = 1): Promise<void> => {
  for (let i = 0; i < times; i += 1) {
    await session.evaluate(() => {
      (window as unknown as { __fixture: { tick(): void } }).__fixture.tick();
    });
    await session.wait(120);
  }
};

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-realm-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 15_000 });
  await runtime.launch();
  session = await runtime.createSession();
  adapter = new MagicCampusAdapter({
    portalUrl: fixtures.url("/portal-page.html"),
    clientUrl: fixtures.url("/secret-realm-page.html"),
    clientSettleMs: 50,
  });
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await session.navigate(fixtures.url("/secret-realm-page.html"));
  logger.info.mockClear();
});

const putEntryOnPage = (index: number): Promise<void> =>
  session.evaluate((n: number) => {
    (window as unknown as { __fixture: { putEntryOnPage(i: number): void } }).__fixture.putEntryOnPage(n);
  }, index);

describe("finding the board", () => {
  it("pages the activity strip until the entry shows", async () => {
    expect(await openSecretRealm(session)).toBe(true);
    expect(await session.isVisible(".sth-root")).toBe(true);
  });

  it("finds it on whichever page this account happens to have it", async () => {
    // Levels differ, so the strip's contents - and the page - differ too.
    for (const page of [0, 1, 2]) {
      await session.navigate(fixtures.url("/secret-realm-page.html"));
      await putEntryOnPage(page);
      expect(await openSecretRealm(session)).toBe(true);
    }
  });

  it("gives up once the pager has come full circle", async () => {
    await session.evaluate(() => {
      (window as unknown as { __fixture: { removeEntry(): void } }).__fixture.removeEntry();
    });
    // Must return, not spin: the strip wraps forever.
    expect(await openSecretRealm(session)).toBe(false);
  });

  it("is idempotent", async () => {
    await openSecretRealm(session);
    expect(await openSecretRealm(session)).toBe(true);
  });

  it("reads the dice left today", async () => {
    await openSecretRealm(session);
    expect((await readSecretRealm(session)).dice).toBe(25);
  });

  it("reports a closed board rather than guessing", async () => {
    expect(await readSecretRealm(session)).toMatchObject({ open: false, dice: null });
  });
});

describe("the auto dialog", () => {
  it("reads the idle state", async () => {
    await openSecretRealm(session);
    expect(await openAutoDialog(session)).toBe(true);

    const state = await readAutoDialog(session);
    expect(state).toMatchObject({ open: true, running: false, countdown: null });
    expect(state.maxRuns).toBe(25);
  });

  it("clamps the count to what the input will take", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);
    await setDice(7);

    expect(await setAutoCount(session, 25)).toBe(7);
    expect(await setAutoCount(session, 0)).toBe(1);
  });

  it("starts a batch and confirms from the dialog", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);

    const outcome = await startAuto(session, 25);
    expect(outcome.started).toBe(true);
    expect(outcome.runs).toBe(25);
    expect((await probe()).running).toBe(true);
  });

  it("reads the running state, countdown included", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);
    await startAuto(session, 3);

    const state = await readAutoDialog(session);
    expect(state.running).toBe(true);
    expect(state.remaining).toBe(3);
    expect(state.countdown).toMatch(/^\d+:\d{2}$/);
  });

  it("stops a running batch, and says so when there was none", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);
    expect(await stopAuto(session)).toBe(false);

    await startAuto(session, 5);
    expect(await stopAuto(session)).toBe(true);
    expect((await readAutoDialog(session)).running).toBe(false);
  });
});

describe("SecretRealmTask", () => {
  it("starts as many rolls as the dice allow", async () => {
    const result = await new SecretRealmTask({ adapter }).run(context());

    expect(result.outcome).toBe("performed");
    expect(result.detail).toContain("đặt 25 lượt");
    expect((await probe()).remaining).toBe(25);
  });

  it("never asks for more rolls than are left", async () => {
    await openSecretRealm(session);
    await setDice(4);

    await new SecretRealmTask({ adapter }).run(context());
    expect((await probe()).remaining).toBe(4);
  });

  it("stops a batch already running before resetting the count", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);
    await startAuto(session, 2);

    const result = await new SecretRealmTask({ adapter }).run(context());
    expect(result.detail).toContain("đã dừng lượt cũ");
    expect((await probe()).remaining).toBe(25);
    expect((await probe()).batches).toBe(2);
  });

  it("reports progress while the game rolls", async () => {
    const task = new SecretRealmTask({ adapter });
    await task.run(context());
    await tick();

    const state = await task.probe(context());
    expect(state.ready).toBe(false);
    expect(state.reason).toContain("đang chạy");
    expect(state.reason).toContain("24");
  });

  it("counts the day from the dice, not from the dialog's own cap", async () => {
    await openSecretRealm(session);
    await setDice(20);

    const state = await new SecretRealmTask({ adapter }).probe(context());
    expect(state.limitToday).toBe(DAILY_ROLLS);
    expect(state.usedToday).toBe(5);
  });

  it("forwards what the game wrote, once", async () => {
    const task = new SecretRealmTask({ adapter });
    await task.run(context());
    await tick();

    await task.probe(context());
    const said = logger.info.mock.calls.filter((call) => String(call[0]).includes("game báo"));
    expect(said).toHaveLength(1);
    expect(String(said[0]?.[0])).toContain("Ngân Phiếu");

    // A second look at the same text must not repeat it.
    logger.info.mockClear();
    await task.probe(context());
    expect(logger.info.mock.calls.filter((c) => String(c[0]).includes("game báo"))).toHaveLength(0);
  });

  it("treats running-with-zero-left as a fault and restarts it", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);
    await session.evaluate(() => {
      (window as unknown as { __fixture: { forceStuck(): void } }).__fixture.forceStuck();
    });

    const task = new SecretRealmTask({ adapter });
    const state = await task.probe(context());
    // Without this it would wait out a countdown that never spends a roll.
    expect(state.ready).toBe(true);
    expect(state.reason).toContain("0 lượt");

    const result = await task.run(context());
    expect(result.outcome).toBe("performed");
    expect(result.detail).toContain("kẹt");
    expect((await probe()).remaining).toBe(25);
  });

  it("does not mistake a healthy batch for a stuck one", async () => {
    const task = new SecretRealmTask({ adapter });
    await task.run(context());

    const state = await task.probe(context());
    expect(state.ready).toBe(false);
    expect(state.reason).toContain("đang chạy");
  });

  it("stays exhausted when it is stuck but the dice are gone too", async () => {
    await openSecretRealm(session);
    await openAutoDialog(session);
    await session.evaluate(() => {
      const f = (window as unknown as { __fixture: { forceStuck(): void; setDice(n: number): void } }).__fixture;
      f.forceStuck();
      f.setDice(0);
    });

    // Restarting cannot help with no dice left, so this is done for the day.
    const state = await new SecretRealmTask({ adapter }).probe(context());
    expect(state.ready).toBe(false);
    expect(state.exhausted).toBe(true);
  });

  it("waits out a board that says why it will not roll", async () => {
    await openSecretRealm(session);
    await session.evaluate(() => {
      (window as unknown as { __fixture: { showNotice(t: string): void } }).__fixture.showNotice(
        "Trúng phải buff bất động trong 5 phút (còn ~1:08)",
      );
    });

    const task = new SecretRealmTask({ adapter });
    const state = await task.probe(context());
    expect(state.ready).toBe(false);
    expect(state.reason).toContain("bất động");
    // The wait comes from the game's own clock, not a guess.
    expect(state.cooldownMs).toBe(68_000);

    const warned = logger.warn.mock.calls.filter((c) => String(c[0]).includes("bàn cờ báo"));
    expect(warned).toHaveLength(1);
  });

  it("calls a refusal blocked, not failed - and spends nothing", async () => {
    await openSecretRealm(session);
    await session.evaluate(() => {
      (window as unknown as { __fixture: { showNotice(t: string): void } }).__fixture.showNotice(
        "Trúng phải buff bất động trong 5 phút",
      );
    });

    const result = await new SecretRealmTask({ adapter }).run(context());
    expect(result.outcome).toBe("blocked");
    expect(result.detail).toContain("game từ chối");
    expect((await probe()).batches).toBe(0);
    expect(result.cooldownMs).toBe(5 * 60_000);
  });

  it("says it is done for the day when the dice run out", async () => {
    await openSecretRealm(session);
    await setDice(0);

    const state = await new SecretRealmTask({ adapter }).probe(context());
    expect(state.ready).toBe(false);
    expect(state.exhausted).toBe(true);
    expect(state.reason).toContain("hết lượt");
  });

  it("hands the board back when the loop ends mid-batch", async () => {
    const task = new SecretRealmTask({ adapter });
    await task.run(context());
    expect(await session.isVisible(".sth-root")).toBe(true);

    // Stopping the task must not leave a full-screen window covering the game.
    await task.release(context());
    expect(await session.isVisible(".sth-root")).toBe(false);
  });

  it("survives a release when the board is already gone", async () => {
    await expect(new SecretRealmTask({ adapter }).release(context())).resolves.toBeUndefined();
  });

  it("leaves the board open while it is actually rolling", async () => {
    // Closing it would stall the countdown, so this one has to stay.
    await new SecretRealmTask({ adapter }).run(context());
    expect(await session.isVisible(".sth-root")).toBe(true);
  });

  it("closes the board once the day is done, so other tasks can work", async () => {
    await openSecretRealm(session);
    await setDice(0);

    await new SecretRealmTask({ adapter }).probe(context());
    expect(await session.isVisible(".sth-root")).toBe(false);
  });

  it("closes the board while waiting out a refusal", async () => {
    await openSecretRealm(session);
    await session.evaluate(() => {
      (window as unknown as { __fixture: { showNotice(t: string): void } }).__fixture.showNotice(
        "Trúng phải buff bất động trong 5 phút",
      );
    });

    await new SecretRealmTask({ adapter }).probe(context());
    expect(await session.isVisible(".sth-root")).toBe(false);
  });

  it("closes the board when a start is refused", async () => {
    await openSecretRealm(session);
    await session.evaluate(() => {
      (window as unknown as { __fixture: { showNotice(t: string): void } }).__fixture.showNotice("Bất động");
    });

    const result = await new SecretRealmTask({ adapter }).run(context());
    expect(result.outcome).toBe("blocked");
    expect(await session.isVisible(".sth-root")).toBe(false);
  });

  it("closes the board rather than sit on it with no dice", async () => {
    await openSecretRealm(session);
    await setDice(0);

    await new SecretRealmTask({ adapter }).run(context());
    expect(await session.isVisible(".sth-root")).toBe(false);
  });

  it("does not spend a roll it cannot afford", async () => {
    await openSecretRealm(session);
    await setDice(0);

    const result = await new SecretRealmTask({ adapter }).run(context());
    expect(result.outcome).toBe("skipped");
    expect((await probe()).batches).toBe(0);
  });
});

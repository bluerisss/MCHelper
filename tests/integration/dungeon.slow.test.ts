import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import {
  DailyDungeonTask,
  MagicCampusAdapter,
  RUNS_PER_DUNGEON_PER_DAY,
  TICKETS_PER_DUNGEON,
  openAutoDungeonPanel,
  openDungeonBoard,
  readAutoDungeonPanel,
  readDungeonCatalogue,
  readDungeonTable,
  readNpcQuests,
  readSelection,
  sameDungeon,
  startAutoDungeon,
  stepNpcQuest,
  travelToDungeonNpc,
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
const account: Account = { id: "t", label: "t", gameId: "magic-campus", server: "S1", enabled: true };

interface FixtureProbe {
  started: string[];
  tickets: string[];
  presses: string[];
  collected: string[];
  confirmed: number;
  declined: number;
  books: number;
  ticketCounts: Record<string, number>;
}
const probe = (): Promise<FixtureProbe> =>
  session.evaluate(() => {
    const f = (window as unknown as { __fixture: FixtureProbe }).__fixture;
    return {
      started: f.started,
      tickets: f.tickets,
      presses: f.presses,
      collected: f.collected,
      confirmed: f.confirmed,
      declined: f.declined,
      books: f.books,
      ticketCounts: f.ticketCounts,
    };
  });

/** Marks a running dungeon as finished, so its reward is waiting. */
const finishRun = (name: string): Promise<void> =>
  session.evaluate((target: string) => {
    (window as unknown as { __fixture: { finish(n: string): void } }).__fixture.finish(target);
  }, name);

/** Pre-sets how many tickets a dungeon has collected today, and holds. */
const setTickets = (name: string, count: number): Promise<void> =>
  session.evaluate((args: { name: string; count: number }) => {
    (window as unknown as { __fixture: { setTickets(n: string, c: number): void } }).__fixture.setTickets(
      args.name,
      args.count,
    );
  }, { name, count });

/** Sets tickets in hand without changing what the NPC still offers. */
const setHeld = (name: string, count: number): Promise<void> =>
  session.evaluate((args: { name: string; count: number }) => {
    (window as unknown as { __fixture: { setHeld(n: string, c: number): void } }).__fixture.setHeld(
      args.name,
      args.count,
    );
  }, { name, count });

const refuse = (name: string): Promise<void> =>
  session.evaluate((target: string) => {
    (window as unknown as { __fixture: { refuseStart: Set<string> } }).__fixture.refuseStart.add(target);
  }, name);

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-dungeon-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 15_000 });
  await runtime.launch();
  session = await runtime.createSession();
  adapter = new MagicCampusAdapter({
    portalUrl: fixtures.url("/portal-page.html"),
    clientUrl: fixtures.url("/dungeon-page.html"),
    clientSettleMs: 50,
  });
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await session.navigate(fixtures.url("/dungeon-page.html"));
});

const freshStore = async (): Promise<FileTaskStateStore> => {
  const store = new FileTaskStateStore(join(artifactsDir, `${String(Math.random())}.json`));
  await store.load();
  return store;
};

const context = (dungeons: readonly string[], dryRun = false): TaskContext => ({
  account,
  session,
  logger: silentLogger,
  dryRun,
  options: { dungeons },
});

describe("readSelection", () => {
  it("defaults to nothing rather than everything", () => {
    expect(readSelection({}).dungeons).toEqual([]);
    expect(readSelection({ dungeons: "not-an-array" }).dungeons).toEqual([]);
  });

  it("keeps only non-empty strings", () => {
    expect(readSelection({ dungeons: ["a", "", 7, null, "b"] }).dungeons).toEqual(["a", "b"]);
  });
});

describe("event board", () => {
  it("opens the window and switches to the dungeon tab", async () => {
    expect(await openDungeonBoard(session)).toBe(true);
  });

  it("is idempotent", async () => {
    await openDungeonBoard(session);
    expect(await openDungeonBoard(session)).toBe(true);
  });

  it("reads every row with its level and NPC", async () => {
    await openDungeonBoard(session);
    const table = await readDungeonTable(session);
    // Six rows, not seven: the board omits Thám Hiểm Di Tích, as the live one does.
    expect(table).toHaveLength(6);
    expect(table.map((row) => row.name)).not.toContain("Thám Hiểm Di Tích");
    expect(table[0]).toMatchObject({
      name: "Mê Huyễn Động",
      requiredLevel: 50,
      map: "Tiên Lạp Thành",
      npcName: "Sử Giả Mở Phụ Bản",
      reachable: true,
    });
  });
});

describe("travel and quests", () => {
  it("names the level gate instead of calling the dungeon skipped", async () => {
    // The NPC offers quests the character cannot take; without this the log
    // just says "no tickets" and the operator cannot tell why.
    const result = await new DailyDungeonTask({ adapter, stateStore: await freshStore() }).run(
      context(["Quỷ Hút Máu"]),
    );
    expect(result.detail).toContain("cần cấp 120");
    expect(result.detail).toContain("nhân vật đang cấp 70");
  });

  it("says a dungeon is done only when the NPC stops offering it", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);

    const result = await new DailyDungeonTask({ adapter, stateStore: await freshStore() }).run(
      context(["Mê Huyễn Động"]),
    );
    expect(result.detail).toContain("đã đủ hôm nay");
  });

  it("takes a quest the game's way - a scripted click is ignored", async () => {
    await openDungeonBoard(session);
    const table = await readDungeonTable(session);
    await travelToDungeonNpc(session, table.find((row) => row.reachable)!.name);

    // The live NPC ignores `element.click()`: the row closes the dialog and no
    // detail window opens, so the Nhận → Xong cycle never starts. The fixture
    // listens on pointerdown for exactly this reason.
    const scripted = await session.evaluate((selector: string) => {
      const row = document.querySelector(selector);
      if (row === null) return false;
      (row as HTMLElement).click();
      return true;
    }, "#stage .mc-win.npc-win .npc-quest");
    expect(scripted).toBe(true);
    expect(await session.isVisible("#stage .mc-win.qp-win")).toBe(false);
  });

  it("strips every wording the NPC uses for a quest title", async () => {
    await openDungeonBoard(session);
    const table = await readDungeonTable(session);
    await travelToDungeonNpc(session, table.find((row) => row.reachable)!.name);

    // "Mở Cửa X" is as real as "Mở Nhiệm Vụ X"; leaving the prefix on makes
    // the name match nothing on the board.
    const quests = await readNpcQuests(session);
    for (const quest of quests) {
      expect(quest.dungeonName).not.toMatch(/^Mở (Nhiệm Vụ|Cửa)/);
    }
  });

  it("walks to the NPC and opens the dialog", async () => {
    await openDungeonBoard(session);
    expect(await travelToDungeonNpc(session, "Mê Huyễn Động", 8000)).toBe(true);
    expect(await session.innerText("#stage .npc-win .npc-name")).toBe("Người Dò Hang");
  });

  it("reports the map change the travel caused", async () => {
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);
    expect(await session.innerText("#stage .hud-strip-text")).toContain("Tiên Lạp Thành");
  });

  it("lists only quests not yet taken", async () => {
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);
    const quests = await readNpcQuests(session);
    expect(quests.map((quest) => quest.dungeonName)).toEqual([
      "Mê Huyễn Động",
      "Kho Báu Đại Mạc",
      "Thám Hiểm",
      // Titled "Mở Cửa …" rather than "Mở Nhiệm Vụ …", and still stripped.
      "Lục Tiên Cảnh",
    ]);
    expect(quests.every((quest) => quest.available)).toBe(true);
  });

  it("a quest takes two presses: Nhận then Xong", async () => {
    // Regression: an early version clicked the quest and stopped there, which
    // opened the detail window and took nothing at all.
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);

    expect(await stepNpcQuest(session, "Mê Huyễn Động")).toBe("Nhận");
    expect((await probe()).tickets).toEqual([]);

    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);
    expect(await stepNpcQuest(session, "Mê Huyễn Động")).toBe("Xong");
    expect((await probe()).tickets).toEqual(["Mê Huyễn Động"]);
  });

  it("tells a takeable quest from one waiting to be handed in", async () => {
    // Regression: treating only "!" as actionable skipped every "?" quest,
    // so no ticket was ever collected.
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);
    expect((await readNpcQuests(session)).every((quest) => quest.state === "takeable")).toBe(true);

    await stepNpcQuest(session, "Mê Huyễn Động");
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);

    const quests = await readNpcQuests(session);
    const taken = quests.find((quest) => quest.dungeonName === "Mê Huyễn Động");
    expect(taken).toMatchObject({ state: "completable", available: true });
  });

  it("returns null for a quest the NPC is not offering", async () => {
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);
    expect(await stepNpcQuest(session, "Quỷ Hút Máu")).toBeNull();
  });

  it("stops offering a dungeon once its tickets are capped", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Kho Báu Đại Mạc", 8000);
    const names = (await readNpcQuests(session)).map((quest) => quest.dungeonName);
    expect(names).not.toContain("Mê Huyễn Động");
  });

  it("offers Thám Hiểm, which the quest board does not list", async () => {
    await openDungeonBoard(session);
    await travelToDungeonNpc(session, "Mê Huyễn Động", 8000);
    expect((await readNpcQuests(session)).map((quest) => quest.dungeonName)).toContain("Thám Hiểm");
  });
});

describe("sameDungeon", () => {
  it("bridges the NPC's shorter name and the card's full one", () => {
    // The NPC says "Thám Hiểm"; the auto card says "Thám Hiểm Di Tích".
    expect(sameDungeon("Thám Hiểm", "Thám Hiểm Di Tích")).toBe(true);
    expect(sameDungeon("Thám Hiểm Di Tích", "Thám Hiểm")).toBe(true);
  });

  it("matches identical names", () => {
    expect(sameDungeon("Mê Huyễn Động", "Mê Huyễn Động")).toBe(true);
  });

  it("does not match unrelated dungeons", () => {
    expect(sameDungeon("Mê Huyễn Động", "Kho Báu Đại Mạc")).toBe(false);
  });

  it("never matches on an empty name", () => {
    expect(sameDungeon("", "Mê Huyễn Động")).toBe(false);
  });
});

describe("readDungeonCatalogue", () => {
  it("merges both lists, since neither is complete", async () => {
    const catalogue = await readDungeonCatalogue(session);
    const names = catalogue.map((entry) => entry.name);
    // Only on the quest board:
    expect(names).toContain("Ảo Ma Tháp");
    // Only in the auto panel:
    expect(names).toContain("Thám Hiểm Di Tích");
  });

  it("marks a board-only dungeon as unrunnable", async () => {
    const catalogue = await readDungeonCatalogue(session);
    const entry = catalogue.find((candidate) => candidate.name === "Ảo Ma Tháp");
    expect(entry).toMatchObject({ hasAutoCard: false, onQuestBoard: true });
  });

  it("marks a card-only dungeon as runnable but off the board", async () => {
    const catalogue = await readDungeonCatalogue(session);
    const entry = catalogue.find((candidate) => candidate.name === "Thám Hiểm Di Tích");
    expect(entry).toMatchObject({ hasAutoCard: true, onQuestBoard: false });
  });

  it("keeps the level requirement from the board", async () => {
    const catalogue = await readDungeonCatalogue(session);
    expect(catalogue.find((entry) => entry.name === "Mê Huyễn Động")?.requiredLevel).toBe(50);
  });

  it("lists each dungeon once", async () => {
    const names = (await readDungeonCatalogue(session)).map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("auto-complete panel", () => {
  it("waits for the cards to render, not just the window", async () => {
    // The fixture renders cards a tick late, as the real panel does.
    expect(await openAutoDungeonPanel(session)).toBe(true);
    expect((await readAutoDungeonPanel(session)).cards.length).toBeGreaterThan(0);
  });

  it("walks the pager so cards past the first page are seen", async () => {
    await openAutoDungeonPanel(session);
    const panel = await readAutoDungeonPanel(session);
    expect(panel.pages).toBe(2);
    expect(panel.cards).toHaveLength(6);
    expect(panel.cards.filter((card) => card.page === 2)).toHaveLength(2);
  });

  it("returns the pager to page one after reading", async () => {
    await openAutoDungeonPanel(session);
    await readAutoDungeonPanel(session);
    expect(await session.innerText("#stage .mc-win.auto-task .mc-pager span")).toBe("1 / 2");
  });

  it("omits a dungeon that has no auto card", async () => {
    await openAutoDungeonPanel(session);
    const panel = await readAutoDungeonPanel(session);
    // The board lists Ảo Ma Tháp, the auto panel does not offer it.
    expect(panel.cards.map((card) => card.name)).not.toContain("Ảo Ma Tháp");
  });

  it("reads the book stock", async () => {
    await openAutoDungeonPanel(session);
    expect((await readAutoDungeonPanel(session)).books).toBe(16);
  });

  it("reports a closed panel instead of guessing", async () => {
    expect(await readAutoDungeonPanel(session)).toMatchObject({ open: false, cards: [] });
  });
});

describe("starting a dungeon", () => {
  it("answers the cost dialog and reports what was spent", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    await openAutoDungeonPanel(session);
    const panel = await readAutoDungeonPanel(session);
    const card = panel.cards.find((entry) => entry.name === "Mê Huyễn Động")!;

    const outcome = await startAutoDungeon(session, card);
    expect(outcome.started).toBe(true);
    expect(outcome.cost).toContain("200.000 bạc");
    expect((await probe()).confirmed).toBe(1);
  });

  it("the dungeon is then counting down", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    await openAutoDungeonPanel(session);
    const card = (await readAutoDungeonPanel(session)).cards.find((entry) => entry.name === "Mê Huyễn Động")!;
    await startAutoDungeon(session, card);
    const after = await readAutoDungeonPanel(session);
    expect(after.cards.find((entry) => entry.name === "Mê Huyễn Động")?.running).toBe(true);
  });

  it("can start a card on a later page", async () => {
    await setTickets("Thám Hiểm", TICKETS_PER_DUNGEON);
    await openAutoDungeonPanel(session);
    const card = (await readAutoDungeonPanel(session)).cards.find((entry) => entry.name === "Thám Hiểm Di Tích")!;
    expect(card.page).toBe(2);
    expect((await startAutoDungeon(session, card)).started).toBe(true);
    expect((await probe()).started).toContain("Thám Hiểm Di Tích");
  });
});

describe("DailyDungeonTask", () => {
  const limits = { dailyLimit: 60, minIntervalMs: 5 * 60 * 1000 };

  it("declares itself configurable, since the operator picks the dungeons", async () => {
    const task = new DailyDungeonTask({ adapter, stateStore: await freshStore() });
    expect(task.configurable).toBe(true);
  });

  it("does nothing when no dungeon is selected", async () => {
    const task = new DailyDungeonTask({ adapter, stateStore: await freshStore() });
    const result = await task.run(context([]));
    expect(result.outcome).toBe("skipped");
    expect(result.detail).toContain("chưa chọn");
    expect((await probe()).started).toEqual([]);
  });

  it("probes not-ready when nothing is selected", async () => {
    const task = new DailyDungeonTask({ adapter, stateStore: await freshStore() });
    expect((await task.probe(context([]))).ready).toBe(false);
  });

  it("collects every ticket, not just one", async () => {
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    const result = await task.run(context(["Mê Huyễn Động", "Kho Báu Đại Mạc"]));

    expect(result.outcome).toBe("performed");
    const seen = await probe();
    // Three tickets each, two presses per ticket.
    expect(seen.ticketCounts["Mê Huyễn Động"]).toBe(TICKETS_PER_DUNGEON);
    expect(seen.ticketCounts["Kho Báu Đại Mạc"]).toBe(TICKETS_PER_DUNGEON);
  });

  it("starts every selected dungeon, because they run concurrently", async () => {
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động", "Kho Báu Đại Mạc"]));

    expect((await probe()).started.sort()).toEqual(["Kho Báu Đại Mạc", "Mê Huyễn Động"]);
    const counters = store.get(account.id, task.id).counters;
    expect(counters["dungeon:Mê Huyễn Động"]).toBe(1);
    expect(counters["dungeon:Kho Báu Đại Mạc"]).toBe(1);
  });

  it("does not restart a dungeon that is already running", async () => {
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động", "Kho Báu Đại Mạc"]));
    const second = await task.run(context(["Mê Huyễn Động", "Kho Báu Đại Mạc"]));

    expect(second.detail).toContain("đang chạy sẵn");
    expect((await probe()).started).toHaveLength(2);
  });

  it("will not start without a ticket, and nothing is spent", async () => {
    // A run is gated on the ticket, not on a concurrency slot. Today's quests
    // are all used up, so none can be collected and none are held.
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    await setHeld("Mê Huyễn Động", 0);
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });

    const panelBefore = await probe();
    const result = await task.run(context(["Mê Huyễn Động"]));
    const after = await probe();

    expect(result.detail).toContain("hết vé");
    expect(after.books).toBe(panelBefore.books);

    // Retired for the day: no point pressing a button the game ignores.
    expect(store.get(account.id, task.id).counters["dungeon:Mê Huyễn Động"]).toBe(
      TICKETS_PER_DUNGEON,
    );
    const second = await task.probe(context(["Mê Huyễn Động"]));
    expect(second.ready).toBe(false);
    expect(second.reason).toContain("đủ");
  });

  it("collects a finished reward", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });

    await task.run(context(["Mê Huyễn Động"]));
    await finishRun("Mê Huyễn Động");

    const result = await task.run(context(["Mê Huyễn Động"]));
    expect((await probe()).collected).toContain("Mê Huyễn Động");
    expect(result.detail).toContain("nhận thưởng");
  });

  it("treats a finished card as idle, not as running", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động"]));
    await finishRun("Mê Huyễn Động");

    const probeResult = await task.probe(context(["Mê Huyễn Động"]));
    expect(probeResult.ready).toBe(true);
    expect(probeResult.reason).toContain("thưởng chờ nhận");
  });

  it("leaves a dungeon alone once the NPC stops offering it", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động"]));

    const seen = await probe();
    expect(seen.ticketCounts["Mê Huyễn Động"]).toBe(TICKETS_PER_DUNGEON);
    expect(seen.presses).toEqual([]);
  });

  it("handles the dungeon whose NPC name is shorter than its card name", async () => {
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Thám Hiểm Di Tích"]));

    const seen = await probe();
    expect(seen.ticketCounts["Thám Hiểm"]).toBe(TICKETS_PER_DUNGEON);
    expect(seen.started).toContain("Thám Hiểm Di Tích");
  });

  it("counts only dungeons the panel confirms are running", async () => {
    await refuse("Kho Báu Đại Mạc");
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động", "Kho Báu Đại Mạc"]));

    const counters = store.get(account.id, task.id).counters;
    expect(counters["dungeon:Mê Huyễn Động"]).toBe(1);
    expect(counters["dungeon:Kho Báu Đại Mạc"]).toBeUndefined();
  });

  it("does not spend quota on a start the game refused", async () => {
    // Pressing the button and paying is not proof: only the timer is.
    await refuse("Mê Huyễn Động");
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    const result = await task.run(context(["Mê Huyễn Động"]));

    expect(store.get(account.id, task.id).counters["dungeon:Mê Huyễn Động"]).toBeUndefined();
    expect(result.detail).toContain("game không khởi động");
    // The silver is gone regardless - the game charges before it decides.
    expect((await probe()).confirmed).toBe(1);
  });

  it("reports a selected dungeon that has no auto card", async () => {
    const task = new DailyDungeonTask({ adapter, stateStore: await freshStore() });
    const result = await task.run(context(["Ảo Ma Tháp"]));
    expect(result.detail).toContain("không có thẻ tự động");
  });

  it("skips a dungeon that is already running", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động"]));
    const second = await task.run(context(["Mê Huyễn Động"]));

    expect(second.detail).toContain("đang chạy");
    expect((await probe()).started.filter((name) => name === "Mê Huyễn Động")).toHaveLength(1);
  });

  it("stops at the per-dungeon daily cap, and reports it as final", async () => {
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    for (let run = 0; run < RUNS_PER_DUNGEON_PER_DAY; run += 1) {
      await store.bump(account.id, task.id, "dungeon:Mê Huyễn Động");
    }
    const result = await task.probe(context(["Mê Huyễn Động"]));
    expect(result.ready).toBe(false);
    expect(result.reason).toContain("đủ");
    // The scheduler's own quota is nowhere near spent, so without this the
    // loop would keep waking until midnight.
    expect(result.exhausted).toBe(true);
  });

  it("treats a dungeon mid-run as temporary, not as finished", async () => {
    await setTickets("Mê Huyễn Động", TICKETS_PER_DUNGEON);
    const store = await freshStore();
    const task = new DailyDungeonTask({ adapter, stateStore: store });
    await task.run(context(["Mê Huyễn Động"]));

    const probeResult = await task.probe(context(["Mê Huyễn Động"]));
    expect(probeResult.ready).toBe(false);
    expect(probeResult.exhausted).toBeUndefined();
    expect(probeResult.cooldownMs).toBeGreaterThan(0);
  });

  it("never acts in dry-run mode", async () => {
    const store = await freshStore();
    const result = await runTaskOnce({
      task: new DailyDungeonTask({ adapter, stateStore: store }),
      context: context(["Mê Huyễn Động"], true),
      store,
      limits,
    });
    expect(result.outcome).toBe("skipped");
    expect((await probe()).started).toEqual([]);
    expect((await probe()).confirmed).toBe(0);
  });
});

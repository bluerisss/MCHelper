import type { BoundingRect, BrowserSession } from "@gamepilot/core";

/**
 * Daily dungeons (`Phụ bản`).
 *
 * Two separate pieces of game UI are involved, and they are reached from
 * different places:
 *
 * - the **event board** (`Z`) lists every dungeon with its level requirement
 *   and a link that walks the character to the NPC who hands out the quest;
 * - the **auto-complete panel** in the activity strip runs the dungeons the
 *   character already holds quests for.
 *
 * Verified against the live client on 2026-12-17.
 */
export const DUNGEON_SELECTORS = {
  /** Opens the event window. Its title carries commas - match loosely. */
  boardButton: '#stage [title*="BOSS kiến nghị"]',
  window: "#stage .mc-win.evl-win",
  tab: "#stage .mc-win.evl-win .mc-tab",
  rows: "#stage .evl-page .da-rows .da-row",
  npcLink: ".gi-link",

  npcWindow: "#stage .mc-win.npc-win",
  npcName: "#stage .mc-win.npc-win .npc-name",
  npcQuest: "#stage .mc-win.npc-win .npc-quest",
  npcQuestName: ".npc-qname",
  npcLeave: "#stage .mc-win.npc-win .npc-leave",

  /**
   * Quest detail window. Clicking a quest in the NPC dialog opens this; the
   * quest is not taken until its button is pressed, which is the step an
   * earlier version missed entirely.
   */
  questWindow: "#stage .mc-win.qp-win",
  questButton: "#stage .mc-win.qp-win .qp-bar button",

  autoWindow: "#stage .mc-win.auto-task",
  autoCard: "#stage .mc-win.auto-task .at-card",
  autoCardName: ".at-name",
  autoCardState: ".at-state",
  autoCardButton: ".act-btn",
  autoPager: "#stage .mc-win.auto-task .mc-pager",
  autoPagerLabel: "#stage .mc-win.auto-task .mc-pager span",
  autoFreeRuns: "#stage .mc-win.auto-task .ds-free",
  autoBooks: "#stage .mc-win.auto-task .ds-book",

  /**
   * Cost confirmation. It is NOT a `.mc-win` and sits outside `#stage`'s
   * window list, so a scan for game windows misses it entirely - which is why
   * an early version saw "Bắt đầu" do nothing at all.
   */
  confirmDialog: ".amount-dialog.confirm-dialog",
  confirmText: ".amount-dialog.confirm-dialog .confirm-text",
  confirmButton: ".amount-dialog.confirm-dialog .amount-btn",
} as const;

/** Affirmative label on the cost dialog. */
export const CONFIRM_YES = "Có";

export const DUNGEON_TAB_LABEL = "Phụ bản";
/** Quest names are "Mở Nhiệm Vụ <dungeon>", so this is how one is matched. */
/**
 * How the NPC titles its quests.
 *
 * Not one wording: most read "Mở Nhiệm Vụ <dungeon>", but at least one reads
 * "Mở Cửa <dungeon>". Stripping only the first leaves `Mở Cửa Lục Tiên Cảnh`
 * as the dungeon name, which then matches nothing on the board.
 */
export const QUEST_PREFIXES = ["Mở Nhiệm Vụ", "Mở Cửa", "Nhiệm Vụ"] as const;

/** Kept for the single-prefix case; prefer `QUEST_PREFIXES`. */
export const QUEST_PREFIX = QUEST_PREFIXES[0];

/**
 * Daily tickets per dungeon. The NPC stops offering a dungeon's quest once
 * this many have been collected, which is how the cap is detected.
 */
export const TICKETS_PER_DUNGEON = 3;

/**
 * Whether two names refer to the same dungeon.
 *
 * The three places a dungeon is named do not agree: the NPC offers
 * "Thám Hiểm" while the auto-complete card is "Thám Hiểm Di Tích". Prefix
 * matching bridges that without hardcoding a translation table.
 */
export const sameDungeon = (left: string, right: string): boolean => {
  const a = left.trim().toLowerCase();
  const b = right.trim().toLowerCase();
  if (a === "" || b === "") return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
};

export interface DungeonInfo {
  readonly name: string;
  /** Character level the game lists as required. */
  readonly requiredLevel: number | null;
  readonly map: string;
  readonly npcName: string;
  /** False when the row offers no clickable NPC link. */
  readonly reachable: boolean;
}

/**
 * Where a quest is in its two-step cycle.
 *
 * The game marks these the usual MMO way - "!" to take, "?" to hand in - and
 * treating only "!" as actionable silently skips every quest that is waiting
 * to be handed in, which is to say every ticket half-collected.
 */
export type NpcQuestState = "takeable" | "completable" | "other";

export interface NpcQuest {
  readonly label: string;
  /** Dungeon this quest opens, derived from the label. */
  readonly dungeonName: string;
  readonly state: NpcQuestState;
  /** True for either step - both are something to click. */
  readonly available: boolean;
  readonly bounds: BoundingRect;
}

/**
 * A card is in exactly one of three states, and conflating the last two costs
 * a run: "finished" looks busy but is really waiting to be collected.
 */
export type CardState = "idle" | "running" | "finished";

export interface AutoDungeonCard {
  readonly name: string;
  /** Page this card is on, 1-based - cards are paginated six at a time. */
  readonly page: number;
  /** Raw state text: "00:00", a countdown, or "Đã hoàn thành". */
  readonly stateText: string;
  readonly state: CardState;
  /** True while a run is in progress. False once it has finished. */
  readonly running: boolean;
  /** True when the run is done and its reward is waiting. */
  readonly finished: boolean;
  /** The card's tooltip, e.g. "6 trận · 18:00 · 200.000 bạc". */
  readonly tooltip: string;
  readonly buttonLabel: string;
  readonly buttonBounds: BoundingRect | null;
}

export interface AutoDungeonPanel {
  readonly open: boolean;
  readonly cards: readonly AutoDungeonCard[];
  readonly pages: number;
  /** Free auto-completes left today, as "used/total" - null when unreadable. */
  readonly freeRuns: string | null;
  /** Stock of "Sách Tự Động Hoàn Thành Phụ Bản". */
  readonly books: number | null;
}

// --- event board -----------------------------------------------------------

/** Opens the event window and switches to the dungeon tab. */
export const openDungeonBoard = async (session: BrowserSession): Promise<boolean> => {
  if (!(await session.isVisible(DUNGEON_SELECTORS.rows))) {
    if (!(await session.isVisible(DUNGEON_SELECTORS.window))) {
      if (!(await session.isVisible(DUNGEON_SELECTORS.boardButton))) return false;
      await session.clickSelector(DUNGEON_SELECTORS.boardButton, { settleMs: 2000 });
      if (!(await session.waitForSelector(DUNGEON_SELECTORS.window, "visible", 15_000))) return false;
    }
    const switched = await session.evaluate((args: { tab: string; label: string }) => {
      const match = [...document.querySelectorAll(args.tab)].find(
        (element) => (element.textContent ?? "").trim() === args.label,
      );
      if (match === undefined) return false;
      (match as HTMLElement).click();
      return true;
    }, { tab: DUNGEON_SELECTORS.tab, label: DUNGEON_TAB_LABEL });
    if (!switched) return false;
    await session.wait(1500);
  }
  return await session.isVisible(DUNGEON_SELECTORS.rows);
};

export const readDungeonTable = async (session: BrowserSession): Promise<readonly DungeonInfo[]> =>
  session.evaluate((args: { rows: string; link: string }): DungeonInfo[] =>
    [...document.querySelectorAll(args.rows)].map((row) => {
      const cells = [...row.children].map((cell) => (cell.textContent ?? "").trim());
      const level = Number.parseInt(cells[1] ?? "", 10);
      const linkEl = row.querySelector(args.link);
      return {
        name: cells[0] ?? "",
        requiredLevel: Number.isFinite(level) ? level : null,
        map: cells[2] ?? "",
        npcName: (cells[3] ?? "").replace(/^\[|\]$/g, ""),
        reachable: linkEl !== null && linkEl.getBoundingClientRect().width > 0,
      };
    }),
  { rows: DUNGEON_SELECTORS.rows, link: DUNGEON_SELECTORS.npcLink });

/**
 * Clicks a dungeon row's NPC link, which walks the character to that NPC and
 * opens the dialog. This is navigation the game offers itself - a shortcut
 * players use - not pathfinding we invented.
 */
export const travelToDungeonNpc = async (
  session: BrowserSession,
  dungeonName: string,
  timeoutMs = 45_000,
): Promise<boolean> => {
  const clicked = await session.evaluate((args: { rows: string; link: string; name: string }) => {
    const row = [...document.querySelectorAll(args.rows)].find((candidate) =>
      (candidate.children[0]?.textContent ?? "").trim() === args.name,
    );
    const link = row?.querySelector(args.link);
    if (link === null || link === undefined) return false;
    (link as HTMLElement).click();
    return true;
  }, { rows: DUNGEON_SELECTORS.rows, link: DUNGEON_SELECTORS.npcLink, name: dungeonName });
  if (!clicked) return false;

  // The walk crosses a map boundary, so this waits on the dialog rather than
  // on a fixed delay.
  return await session.waitForSelector(DUNGEON_SELECTORS.npcWindow, "visible", timeoutMs);
};

// --- NPC dialog ------------------------------------------------------------

export const readNpcQuests = async (session: BrowserSession): Promise<readonly NpcQuest[]> =>
  session.evaluate((args: { quest: string; qname: string; mark: string; prefixes: readonly string[] }): NpcQuest[] =>
    [...document.querySelectorAll(args.quest)].map((button) => {
      const rect = button.getBoundingClientRect();
      const label = (button.querySelector(args.qname)?.textContent ?? "").trim();
      const prefix = args.prefixes.find((candidate) => label.startsWith(candidate));
      const dungeonName = prefix === undefined ? label : label.slice(prefix.length).trim();

      // Three independent signals agree; the glyph is the primary one and the
      // title is the fallback if the game ever restyles the marks.
      const glyph = (button.querySelector(args.mark)?.textContent ?? "").trim();
      const title = button.getAttribute("title") ?? "";
      const state: NpcQuestState =
        glyph === "!" || /có thể nhận/i.test(title)
          ? "takeable"
          : glyph === "?" || /hoàn thành/i.test(title)
            ? "completable"
            : "other";

      return {
        label,
        dungeonName,
        state,
        available: state !== "other",
        bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    }),
  {
    quest: DUNGEON_SELECTORS.npcQuest,
    qname: DUNGEON_SELECTORS.npcQuestName,
    mark: ".npc-mark",
    prefixes: QUEST_PREFIXES,
  });

/**
 * Advances one quest by a single step.
 *
 * A dungeon ticket takes two presses, not one: clicking the quest in the NPC
 * dialog opens a detail window whose button reads "Nhận" (take it) or "Xong"
 * (hand it in), and only the full `Nhận → Xong` cycle yields a ticket.
 *
 * **Both presses must be real mouse events.** A page-side `.click()` on the
 * quest row does nothing but close the NPC dialog - no detail window opens,
 * so the cycle never starts and no ticket is ever collected. Measured on the
 * live client after a run reported taking nothing.
 *
 * `name` is the quest's own full label where the caller has it - matched
 * exactly, so two quests sharing a word cannot be confused - and a bare
 * dungeon name otherwise, which falls back to a substring match.
 *
 * Returns the label that was pressed, so the caller can count cycles.
 */
export const stepNpcQuest = async (
  session: BrowserSession,
  name: string,
): Promise<string | null> => {
  const rowBy = (match: string): string =>
    `${DUNGEON_SELECTORS.npcQuest}:has(${DUNGEON_SELECTORS.npcQuestName}:${match}(${JSON.stringify(name)}))`;

  const exact = rowBy("text-is");
  const row = (await session.isVisible(exact)) ? exact : rowBy("has-text");
  if (!(await session.isVisible(row))) return null;

  await session.clickSelector(row);
  if (!(await session.waitForSelector(DUNGEON_SELECTORS.questWindow, "visible", 8000))) return null;

  const pressed = await session.innerText(DUNGEON_SELECTORS.questButton);
  if (pressed === null || pressed.trim() === "") return null;
  await session.clickSelector(DUNGEON_SELECTORS.questButton);

  // Both presses close the dialogs, so the NPC has to be reopened to continue.
  await session.wait(2200);
  return pressed.trim();
};

/** True when the NPC still offers a quest for this dungeon. */
export const npcOffersQuest = async (session: BrowserSession, dungeonName: string): Promise<boolean> => {
  const quests = await readNpcQuests(session);
  return quests.some((quest) => sameDungeon(quest.dungeonName, dungeonName));
};

/**
 * Clicks an element through the page instead of through Playwright.
 *
 * These panels stack: the quest board, the NPC dialog and the auto-complete
 * window can all be open at once, and Playwright's actionability check times
 * out on a control an unrelated window happens to overlap. Used only for the
 * tool's own navigation - opening, closing and paging - never for an action
 * that spends something.
 */
const clickThroughPage = async (session: BrowserSession, selector: string, settleMs = 700): Promise<boolean> => {
  const clicked = await session.evaluate((target: string) => {
    const element = document.querySelector(target);
    if (element === null || element.getBoundingClientRect().width === 0) return false;
    (element as HTMLElement).click();
    return true;
  }, selector);
  if (clicked) await session.wait(settleMs);
  return clicked;
};

export const leaveNpc = async (session: BrowserSession): Promise<void> => {
  await clickThroughPage(session, DUNGEON_SELECTORS.npcLeave, 900);
};

// --- auto-complete panel ---------------------------------------------------

/**
 * Opens the auto-complete panel and waits until it has actually populated.
 *
 * The window appears before its cards do, so waiting on the window alone
 * returns a panel whose buttons have no layout yet - which reads as "this
 * dungeon has no card" and silently skips everything.
 */
export const openAutoDungeonPanel = async (session: BrowserSession): Promise<boolean> => {
  if (!(await session.isVisible(DUNGEON_SELECTORS.autoWindow))) {
    const clicked = await session.evaluate(() => {
      const icon = [...document.querySelectorAll("#stage .act-strip .act-icon")].find((element) =>
        (element.querySelector(".activity-label")?.textContent ?? "").includes("Tự động hoàn thành"),
      );
      if (icon === undefined) return false;
      (icon as HTMLElement).click();
      return true;
    });
    if (!clicked) return false;
    if (!(await session.waitForSelector(DUNGEON_SELECTORS.autoWindow, "visible", 15_000))) return false;
  }
  if (!(await session.waitForSelector(DUNGEON_SELECTORS.autoCard, "visible", 10_000))) return false;
  return await waitForCardButtons(session);
};

/**
 * Turns the card pager one page.
 *
 * Clicked through the page rather than through Playwright because the arrows
 * are 14x14 and Playwright's actionability checks time out on them; the arrows
 * are identified by their glyphs, which is what a player sees.
 */
const turnPage = async (session: BrowserSession, direction: "next" | "previous"): Promise<boolean> => {
  const turned = await session.evaluate((args: { pager: string; glyph: string }) => {
    const buttons = [...(document.querySelector(args.pager)?.querySelectorAll("button") ?? [])];
    const match = buttons.find((button) => (button.textContent ?? "").includes(args.glyph));
    if (match === undefined || match.disabled) return false;
    match.click();
    return true;
  }, { pager: DUNGEON_SELECTORS.autoPager, glyph: direction === "next" ? "▶" : "◀" });
  if (turned) await session.wait(800);
  return turned;
};

/** Waits until at least one card's start button has a real box. */
const waitForCardButtons = async (session: BrowserSession, timeoutMs = 8000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ready = await session.evaluate((args: { card: string; button: string }) =>
      [...document.querySelectorAll(args.card)].some(
        (card) => (card.querySelector(args.button)?.getBoundingClientRect().width ?? 0) > 0,
      ),
    { card: DUNGEON_SELECTORS.autoCard, button: DUNGEON_SELECTORS.autoCardButton });
    if (ready) return true;
    if (Date.now() > deadline) return false;
    await session.wait(250);
  }
};

const readCurrentPage = (session: BrowserSession, page: number): Promise<readonly AutoDungeonCard[]> =>
  session.evaluate((args: { card: string; name: string; state: string; button: string; page: number }): AutoDungeonCard[] =>
    [...document.querySelectorAll(args.card)].map((card) => {
      const button = card.querySelector(args.button);
      const rect = button?.getBoundingClientRect();
      const stateText = (card.querySelector(args.state)?.textContent ?? "").trim();
      const label = (button?.textContent ?? "").trim();
      // Three states, told apart by the button: "Bắt đầu" is idle, "Nhận
      // thưởng" means the run finished and the reward is waiting, anything
      // else with a non-zero clock is still running.
      const finished = /nhận thưởng/i.test(label);
      const running = !finished && stateText !== "" && stateText !== "00:00";
      return {
        name: (card.querySelector(args.name)?.textContent ?? "").trim(),
        page: args.page,
        stateText,
        state: finished ? ("finished" as const) : running ? ("running" as const) : ("idle" as const),
        running,
        finished,
        tooltip: card.getAttribute("title") ?? "",
        buttonLabel: (button?.textContent ?? "").trim(),
        buttonBounds:
          rect === undefined || rect.width === 0
            ? null
            : { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    }),
  {
    card: DUNGEON_SELECTORS.autoCard,
    name: DUNGEON_SELECTORS.autoCardName,
    state: DUNGEON_SELECTORS.autoCardState,
    button: DUNGEON_SELECTORS.autoCardButton,
    page,
  });

/**
 * Reads every card, walking the pager.
 *
 * The panel shows six cards at a time, so a single read would miss most of
 * them; the pager is walked back to page one afterwards so repeated reads see
 * the same starting state.
 */
export const readAutoDungeonPanel = async (session: BrowserSession): Promise<AutoDungeonPanel> => {
  if (!(await session.isVisible(DUNGEON_SELECTORS.autoWindow))) {
    return { open: false, cards: [], pages: 0, freeRuns: null, books: null };
  }

  const pagerText = (await session.innerText(DUNGEON_SELECTORS.autoPagerLabel)) ?? "";
  const pages = Number.parseInt(pagerText.split("/")[1]?.trim() ?? "1", 10) || 1;

  const cards: AutoDungeonCard[] = [];
  for (let page = 1; page <= pages; page += 1) {
    cards.push(...(await readCurrentPage(session, page)));
    if (page < pages && !(await turnPage(session, "next"))) break;
  }
  // Return to the first page so the next read starts from a known position.
  for (let page = pages; page > 1; page -= 1) {
    if (!(await turnPage(session, "previous"))) break;
  }

  const freeRuns = await session.innerText(DUNGEON_SELECTORS.autoFreeRuns);
  const booksText = await session.innerText(DUNGEON_SELECTORS.autoBooks);
  const books = booksText === null ? null : Number.parseInt(booksText.replace(/\D/g, ""), 10);

  return {
    open: true,
    cards,
    pages,
    freeRuns,
    books: Number.isFinite(books) ? books : null,
  };
};

/**
 * Turns to the page a card is on, then presses its start button.
 *
 * This one spends resources, so unlike the navigation clicks it hit-tests
 * first: the button must be the element actually under its own centre. A
 * covered button means another window is in the way, and pressing it blindly
 * could land somewhere else entirely.
 */
export interface StartOutcome {
  readonly started: boolean;
  /** The cost the game asked to confirm, e.g. "Xác nhận mất 200.000 bạc?". */
  readonly cost: string | null;
  readonly reason: string;
}

/**
 * Answers the cost dialog, if one appeared.
 *
 * Starting a dungeon spends silver, and the game asks before taking it. The
 * operator authorised that when they ticked the dungeon, so this confirms -
 * but it reports the amount so the run log says what was spent.
 */
const confirmCost = async (session: BrowserSession, timeoutMs = 4000): Promise<string | null> => {
  if (!(await session.waitForSelector(DUNGEON_SELECTORS.confirmDialog, "visible", timeoutMs))) return null;
  const cost = (await session.innerText(DUNGEON_SELECTORS.confirmText)) ?? "";
  const confirmed = await session.evaluate((args: { button: string; yes: string }) => {
    const match = [...document.querySelectorAll(args.button)].find(
      (button) => (button.textContent ?? "").trim() === args.yes,
    );
    if (match === undefined) return false;
    (match as HTMLElement).click();
    return true;
  }, { button: DUNGEON_SELECTORS.confirmButton, yes: CONFIRM_YES });
  if (!confirmed) return null;
  await session.wait(1500);
  return cost === "" ? "(không đọc được chi phí)" : cost;
};

/**
 * Collects a finished run's reward, freeing the slot for the next one.
 *
 * The game runs one auto-complete at a time, so a finished-but-uncollected
 * card blocks everything else - leaving it is what made a second start take
 * the silver and then do nothing.
 */
export const collectFinished = async (session: BrowserSession, card: AutoDungeonCard): Promise<boolean> => {
  for (let page = 1; page < card.page; page += 1) {
    if (!(await turnPage(session, "next"))) return false;
  }
  const clicked = await session.evaluate((args: { card: string; name: string; button: string; target: string }) => {
    const match = [...document.querySelectorAll(args.card)].find(
      (element) => (element.querySelector(args.name)?.textContent ?? "").trim() === args.target,
    );
    const button = match?.querySelector(args.button);
    if (button === null || button === undefined) return false;
    if (!/nhận thưởng/i.test((button.textContent ?? "").trim())) return false;
    (button as HTMLElement).click();
    return true;
  }, {
    card: DUNGEON_SELECTORS.autoCard,
    name: DUNGEON_SELECTORS.autoCardName,
    button: DUNGEON_SELECTORS.autoCardButton,
    target: card.name,
  });
  if (clicked) await session.wait(2000);
  for (let page = card.page; page > 1; page -= 1) {
    if (!(await turnPage(session, "previous"))) break;
  }
  return clicked;
};

/** Dismisses a cost dialog without paying, so a later click is not blocked. */
export const declineCost = async (session: BrowserSession): Promise<void> => {
  if (!(await session.isVisible(DUNGEON_SELECTORS.confirmDialog))) return;
  await session.evaluate((args: { button: string; yes: string }) => {
    const match = [...document.querySelectorAll(args.button)].find(
      (button) => (button.textContent ?? "").trim() !== args.yes,
    );
    (match as HTMLElement | undefined)?.click();
  }, { button: DUNGEON_SELECTORS.confirmButton, yes: CONFIRM_YES });
  await session.wait(600);
};

export const startAutoDungeon = async (
  session: BrowserSession,
  card: AutoDungeonCard,
): Promise<StartOutcome> => {
  for (let page = 1; page < card.page; page += 1) {
    if (!(await turnPage(session, "next"))) {
      return { started: false, cost: null, reason: "không chuyển được trang" };
    }
  }
  const clicked = await session.evaluate((args: { card: string; name: string; button: string; target: string }) => {
    const match = [...document.querySelectorAll(args.card)].find(
      (element) => (element.querySelector(args.name)?.textContent ?? "").trim() === args.target,
    );
    const button = match?.querySelector(args.button);
    if (button === null || button === undefined) return false;

    const rect = button.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const atPoint = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (atPoint !== button && !button.contains(atPoint)) return false;

    (button as HTMLElement).click();
    return true;
  }, {
    card: DUNGEON_SELECTORS.autoCard,
    name: DUNGEON_SELECTORS.autoCardName,
    button: DUNGEON_SELECTORS.autoCardButton,
    target: card.name,
  });
  if (!clicked) {
    return { started: false, cost: null, reason: 'nút "Bắt đầu" không bấm được (có thể bị che)' };
  }

  const cost = await confirmCost(session);
  await session.wait(1200);
  // Leave the pager where it was found, so a later read starts from page one.
  for (let page = card.page; page > 1; page -= 1) {
    if (!(await turnPage(session, "previous"))) break;
  }
  return {
    started: true,
    cost,
    reason: cost === null ? "đã bấm, game không hỏi chi phí" : `đã xác nhận: ${cost}`,
  };
};

export const closeAutoDungeonPanel = async (session: BrowserSession): Promise<void> => {
  await clickThroughPage(session, `${DUNGEON_SELECTORS.autoWindow} .mc-close`);
};

export const closeDungeonBoard = async (session: BrowserSession): Promise<void> => {
  await clickThroughPage(session, `${DUNGEON_SELECTORS.window} .mc-close`);
};

export interface DungeonEntry {
  /** Canonical name - the auto-complete card's, when there is one. */
  readonly name: string;
  /** Other names the same dungeon goes by, e.g. the quest board's. */
  readonly aliases: readonly string[];
  readonly requiredLevel: number | null;
  readonly map: string | null;
  /** False for a dungeon the quest board lists but auto-complete cannot run. */
  readonly hasAutoCard: boolean;
  /** False for a dungeon with no quest row - it cannot be ticketed from here. */
  readonly onQuestBoard: boolean;
}

/**
 * The full set of dungeons, merged from both places the game lists them.
 *
 * Neither list is complete on its own: the quest board omits "Thám Hiểm Di
 * Tích", and the auto-complete panel omits "Ảo Ma Tháp". A catalogue built
 * from one of them silently hides dungeons the operator can actually run.
 */
export const readDungeonCatalogue = async (session: BrowserSession): Promise<readonly DungeonEntry[]> => {
  const board = (await openDungeonBoard(session)) ? await readDungeonTable(session) : [];
  await closeDungeonBoard(session);

  const cards = (await openAutoDungeonPanel(session)) ? (await readAutoDungeonPanel(session)).cards : [];
  await closeAutoDungeonPanel(session);

  const entries: DungeonEntry[] = [];
  const push = (entry: DungeonEntry): void => {
    const existing = entries.find((candidate) => sameDungeon(candidate.name, entry.name));
    if (existing === undefined) {
      entries.push(entry);
      return;
    }
    // Prefer the auto card's name: that is what a start has to match.
    const index = entries.indexOf(existing);
    entries[index] = {
      name: entry.hasAutoCard ? entry.name : existing.name,
      aliases: [...new Set([...existing.aliases, ...entry.aliases, existing.name, entry.name])].filter(
        (alias) => alias !== (entry.hasAutoCard ? entry.name : existing.name),
      ),
      requiredLevel: existing.requiredLevel ?? entry.requiredLevel,
      map: existing.map ?? entry.map,
      hasAutoCard: existing.hasAutoCard || entry.hasAutoCard,
      onQuestBoard: existing.onQuestBoard || entry.onQuestBoard,
    };
  };

  for (const row of board) {
    push({
      name: row.name,
      aliases: [],
      requiredLevel: row.requiredLevel,
      map: row.map,
      hasAutoCard: false,
      onQuestBoard: true,
    });
  }
  for (const card of cards) {
    push({
      name: card.name,
      aliases: [],
      requiredLevel: null,
      map: null,
      hasAutoCard: true,
      onQuestBoard: false,
    });
  }
  return entries;
};

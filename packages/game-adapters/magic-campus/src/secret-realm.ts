import type { BrowserSession } from "@gamepilot/core";

/**
 * Mạo Hiểm Bí Cảnh - a board the character walks by rolling dice.
 *
 * It is reached from the activity strip at the top of the screen, which pages
 * with `.act-pg` arrows. **Which page it is on varies by account** - the strip
 * lists what that character has unlocked - so it is searched for every time,
 * never looked up at a remembered position. Its label is clipped on a narrow
 * screen, so matching uses the label's full text, not what is drawn.
 *
 * The board itself opens as `.sth-root`, outside the `.mc-win` list.
 *
 * Verified against the live client on 2026-12-18.
 */
export const SECRET_REALM_SELECTORS = {
  activityIcon: ".act-icon",
  activityLabel: ".activity-label-text",
  pageDown: ".act-pg.down",
  pageNumber: ".act-pgnum",
  toggle: ".act-toggle",

  root: ".sth-root",
  exit: ".sth-exit",
  bigButton: ".sth-big",
  diceButton: ".sth-big.pt",
  autoButton: ".sth-big.auto",
  count: ".sth-strip .sth-count",

  autoWindow: ".sth-autowin",
  autoInput: ".sth-autowin .sth-n",
  autoTime: ".sth-autowin .sth-time",
  autoLabel: ".sth-autowin .sth-lbl",
  autoLog: ".sth-autowin .sth-log",
  autoClose: ".sth-autowin .mc-close",
  message: ".sth-msg",
} as const;

export const SECRET_REALM_LABEL = "Mạo Hiểm Bí Cảnh";

/**
 * Rolls granted per day.
 *
 * The auto input's `max` is the dice *left*, so it cannot stand in for the
 * allowance; this is the ceiling it starts from each day.
 */
export const DAILY_ROLLS = 25;

export interface AutoDialogState {
  readonly open: boolean;
  /** True while the game is rolling on its own. */
  readonly running: boolean;
  /** Runs left in the batch the game is working through. */
  readonly remaining: number | null;
  /** Countdown to the next roll, verbatim (e.g. `"1:51"`). */
  readonly countdown: string | null;
  /**
   * Upper bound the input declares. Measured: this tracks the dice left
   * today, not the daily allowance - it read 25 with 25 dice and 24 with 24.
   */
  readonly maxRuns: number;
  /** The dialog's own scrolling log. */
  readonly log: string;
}

export interface SecretRealmState {
  readonly open: boolean;
  /** Dice left today - the real budget, whatever the input allows. */
  readonly dice: number | null;
  readonly auto: AutoDialogState;
  /**
   * Whatever the board is announcing, verbatim.
   *
   * This is where the game explains a refusal - an immobilising debuff, for
   * instance - so a start that does nothing is not a mystery.
   */
  readonly notice: string | null;
}

/** `"(còn ~1:08)"` and similar → milliseconds. */
export const noticeWaitMs = (notice: string | null): number | null => {
  if (notice === null) return null;
  const clock = /(\d+):(\d{2})/.exec(notice);
  if (clock !== null) {
    return (Number.parseInt(clock[1] ?? "0", 10) * 60 + Number.parseInt(clock[2] ?? "0", 10)) * 1000;
  }
  const minutes = /(\d+)\s*phút/i.exec(notice);
  return minutes === null ? null : Number.parseInt(minutes[1] ?? "0", 10) * 60_000;
};

const CLOSED_DIALOG: AutoDialogState = {
  open: false,
  running: false,
  remaining: null,
  countdown: null,
  maxRuns: DAILY_ROLLS,
  log: "",
};

/**
 * The entry, matched on label text rather than on a position.
 *
 * `:has-text` is a substring match, so it survives the stray whitespace the
 * strip adds; "Huy Chương Mạo Hiểm" shares a prefix but not this whole
 * phrase, so there is no ambiguity.
 */
const ENTRY_SELECTOR = `${SECRET_REALM_SELECTORS.activityIcon}:has(${SECRET_REALM_SELECTORS.activityLabel}:has-text("${SECRET_REALM_LABEL}"))`;

/** Which page the strip is showing, when it says. */
const currentPage = async (session: BrowserSession): Promise<string | null> => {
  const text = await session.innerText(SECRET_REALM_SELECTORS.pageNumber);
  const trimmed = text?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

/**
 * Searches the whole activity strip for the entry and opens it.
 *
 * Every account has its own strip - what is unlocked, and so which page a
 * thing lands on, differs - so this walks the pages and stops when the pager
 * returns to where it started. Nothing is assumed about page count or order.
 */
export const openSecretRealm = async (session: BrowserSession): Promise<boolean> => {
  if (await session.isVisible(SECRET_REALM_SELECTORS.root)) return true;
  if (!(await findEntry(session))) return false;

  await session.clickSelector(ENTRY_SELECTOR);
  if (!(await session.waitForSelector(SECRET_REALM_SELECTORS.root, "visible", 25_000))) return false;
  // The board paints its pieces a beat after the backdrop.
  await session.wait(2000);
  return true;
};

/** Pages the strip until the entry is on screen. */
const findEntry = async (session: BrowserSession): Promise<boolean> => {
  // The strip can be collapsed; expand it before concluding it lacks the entry.
  if (!(await session.isVisible(SECRET_REALM_SELECTORS.activityIcon))) {
    await clickIfHittable(session, SECRET_REALM_SELECTORS.toggle);
    await session.wait(900);
  }

  const seen = new Set<string>();
  // A generous bound in case the pager reports no page number to cycle on.
  for (let step = 0; step < 16; step += 1) {
    if (await session.isVisible(ENTRY_SELECTOR)) return true;

    const page = await currentPage(session);
    if (page !== null) {
      if (seen.has(page)) return false; // back where we started
      seen.add(page);
    }
    if (!(await session.isVisible(SECRET_REALM_SELECTORS.pageDown))) return false;
    await session.clickSelector(SECRET_REALM_SELECTORS.pageDown);
    await session.wait(1100);
  }
  return await session.isVisible(ENTRY_SELECTOR);
};

export const closeSecretRealm = async (session: BrowserSession): Promise<void> => {
  if (await session.isVisible(SECRET_REALM_SELECTORS.autoWindow)) {
    await clickIfHittable(session, SECRET_REALM_SELECTORS.autoClose);
    await session.wait(600);
  }
  if (await session.isVisible(SECRET_REALM_SELECTORS.exit)) {
    await clickIfHittable(session, SECRET_REALM_SELECTORS.exit);
    await session.wait(1200);
  }
};

export const openAutoDialog = async (session: BrowserSession): Promise<boolean> => {
  if (await session.isVisible(SECRET_REALM_SELECTORS.autoWindow)) return true;
  if (!(await session.isVisible(SECRET_REALM_SELECTORS.autoButton))) return false;
  await session.clickSelector(SECRET_REALM_SELECTORS.autoButton);
  return await session.waitForSelector(SECRET_REALM_SELECTORS.autoWindow, "visible", 15_000);
};

export const readAutoDialog = async (session: BrowserSession): Promise<AutoDialogState> =>
  session.evaluate((args: typeof SECRET_REALM_SELECTORS): AutoDialogState => {
    const win = document.querySelector(args.autoWindow);
    if (win === null) {
      return { open: false, running: false, remaining: null, countdown: null, maxRuns: 25, log: "" };
    }
    const buttons = [...win.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim());
    const input = win.querySelector(".sth-n");
    const declared = Number.parseInt(input?.getAttribute("max") ?? "", 10);
    const labels = [...win.querySelectorAll(".sth-lbl")].map((e) => (e.textContent ?? "").trim());
    const left = labels.map((text) => /còn\s+(\d+)/i.exec(text)).find((m) => m !== null);
    const time = (win.querySelector(".sth-time")?.textContent ?? "").trim();

    return {
      open: true,
      // Idle shows an input and "Bắt đầu"; running swaps both for "Dừng".
      running: buttons.includes("Dừng"),
      remaining: left === null || left === undefined ? null : Number.parseInt(left[1] ?? "0", 10),
      countdown: time === "" ? null : time,
      maxRuns: Number.isFinite(declared) && declared > 0 ? declared : 25,
      log: (win.querySelector(".sth-log")?.textContent ?? "").trim(),
    };
  }, SECRET_REALM_SELECTORS);

export const readSecretRealm = async (session: BrowserSession): Promise<SecretRealmState> => {
  if (!(await session.isVisible(SECRET_REALM_SELECTORS.root))) {
    return { open: false, dice: null, auto: CLOSED_DIALOG, notice: null };
  }
  const dice = await session.evaluate((args: typeof SECRET_REALM_SELECTORS): number | null => {
    // The dice button and its counter are siblings on the strip, so the
    // counter is matched by position rather than by a class of its own.
    const big = document.querySelector(args.diceButton);
    if (big === null) return null;
    const left = big.getBoundingClientRect().left;
    for (const node of document.querySelectorAll(args.count)) {
      const rect = node.getBoundingClientRect();
      if (Math.abs(rect.left - left) > 60) continue;
      const match = /(\d+)/.exec(node.textContent ?? "");
      if (match !== null) return Number.parseInt(match[1] ?? "0", 10);
    }
    return null;
  }, SECRET_REALM_SELECTORS);

  return { open: true, dice, auto: await readAutoDialog(session), notice: await readNotice(session) };
};

/** The board's own announcement, when it is showing one. */
export const readNotice = async (session: BrowserSession): Promise<string | null> =>
  session.evaluate((selector: string): string | null => {
    for (const node of document.querySelectorAll(selector)) {
      if (node.getBoundingClientRect().width === 0) continue;
      const text = (node.textContent ?? "").trim();
      if (text !== "") return text;
    }
    return null;
  }, SECRET_REALM_SELECTORS.message);

/**
 * Presses "Dừng". Returns false when the dialog was not running.
 *
 * Stopping swaps the dialog's whole body for the idle one, so this waits for
 * the input to exist rather than for a fixed delay - pressing "Bắt đầu" into
 * a half-rendered dialog is how a restart silently does nothing.
 */
export const stopAuto = async (session: BrowserSession): Promise<boolean> => {
  if (!(await readAutoDialog(session)).running) return false;
  if (!(await clickButtonByText(session, "Dừng"))) return false;

  await session.waitForSelector(SECRET_REALM_SELECTORS.autoInput, "visible", 8000);
  await session.wait(800);
  return !(await readAutoDialog(session)).running;
};

/**
 * Sets the batch size, clamped to what the input declares it will take.
 *
 * Returns the value the input actually holds afterwards - the game rewrites
 * it, so what was typed is not necessarily what will run.
 */
export const setAutoCount = async (session: BrowserSession, runs: number): Promise<number | null> => {
  if (!(await session.isVisible(SECRET_REALM_SELECTORS.autoInput))) return null;
  const { maxRuns } = await readAutoDialog(session);
  const wanted = Math.max(1, Math.min(runs, maxRuns));

  await session.fill(SECRET_REALM_SELECTORS.autoInput, String(wanted));
  await session.wait(700);
  return await session.evaluate((selector: string): number | null => {
    const input = document.querySelector(selector) as HTMLInputElement | null;
    if (input === null) return null;
    const value = Number.parseInt(input.value, 10);
    return Number.isFinite(value) ? value : null;
  }, SECRET_REALM_SELECTORS.autoInput);
};

export interface StartOutcome {
  readonly started: boolean;
  readonly runs: number | null;
  readonly reason: string;
}

/** Presses "Bắt đầu" and confirms from the dialog that it really started. */
export const startAuto = async (session: BrowserSession, runs: number): Promise<StartOutcome> => {
  const set = await setAutoCount(session, runs);
  if (set === null) return { started: false, runs: null, reason: "không đặt được số lần" };

  if (!(await clickButtonByText(session, "Bắt đầu"))) {
    return { started: false, runs: set, reason: '"Bắt đầu" không bấm được (thiếu nút hoặc bị che)' };
  }

  // Wait for the game to confirm, rather than press again: a second click
  // would risk a second batch. The click itself happens exactly once.
  const after = await waitForRunning(session, 8000);
  if (!after.running) {
    // The board usually says why; pass its words on rather than guess.
    const notice = await readNotice(session);
    return {
      started: false,
      runs: set,
      reason: notice === null ? "đã bấm nhưng game không chuyển sang đang chạy" : `game từ chối: ${notice}`,
    };
  }
  return { started: true, runs: after.remaining ?? set, reason: `đã bắt đầu ${String(set)} lần` };
};

/** Polls the dialog until it reports a running batch, or the budget runs out. */
const waitForRunning = async (session: BrowserSession, timeoutMs: number): Promise<AutoDialogState> => {
  const deadline = Date.now() + timeoutMs;
  let state = await readAutoDialog(session);
  while (!state.running && Date.now() < deadline) {
    await session.wait(500);
    state = await readAutoDialog(session);
  }
  return state;
};

/**
 * Clicks a button of the auto dialog by its label, hit-testing first.
 *
 * Starting a batch spends dice, so the point must really belong to the button
 * rather than to something covering it. The lookup runs page-side, so it uses
 * plain DOM - `:has-text()` is a Playwright selector and means nothing here.
 */
const clickButtonByText = async (session: BrowserSession, label: string): Promise<boolean> =>
  session.evaluate((args: { win: string; label: string }) => {
    const win = document.querySelector(args.win);
    if (win === null) return false;
    const button = [...win.querySelectorAll("button")].find(
      (candidate) => (candidate.textContent ?? "").trim() === args.label,
    );
    if (button === undefined) return false;

    const rect = button.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const atPoint = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (atPoint !== button && !button.contains(atPoint)) return false;

    button.click();
    return true;
  }, { win: SECRET_REALM_SELECTORS.autoWindow, label });

/** Clicks a plain CSS target if the point belongs to it. */
const clickIfHittable = async (session: BrowserSession, selector: string): Promise<boolean> =>
  session.evaluate((sel: string) => {
    const element = document.querySelector(sel);
    if (element === null) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const atPoint = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (atPoint !== element && !element.contains(atPoint)) return false;
    (element as HTMLElement).click();
    return true;
  }, selector);

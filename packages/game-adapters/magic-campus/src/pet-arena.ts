import type { BoundingRect, BrowserSession } from "@gamepilot/core";

/**
 * The pet arena panel (`Đấu pet`).
 *
 * The game already tracks everything that matters - how many challenges are
 * left today and how long the cooldown has to run - so this reads those
 * numbers rather than keeping a parallel count. Observed on 2026-12-16: the
 * cooldown is exactly 10 minutes and the daily allowance is 20.
 */
export const PET_ARENA_SELECTORS = {
  openButton: '#stage .hud-fun .hud-red-btn:has-text("Đấu Pet")',
  window: "#stage .mc-win.pbt-win",
  close: "#stage .mc-win.pbt-win .mc-close",
  grid: "#stage .mc-win.pbt-win .pbt-grid",
  challengeButton: ".pbt-fight",
  log: "#stage .mc-win.pbt-win .pbt-log",
} as const;

const LABELS = {
  attempts: "Số lần khiêu chiến",
  cooldown: "T.gian chờ k.chiến",
  points: "Điểm hiện tại",
  rank: "Hạng h.tại của bạn",
} as const;

export interface ArenaOpponent {
  readonly rank: number | null;
  readonly teamName: string;
  readonly ownerName: string;
  /** The opponent team's own win rate, 0-100. Lower should be an easier fight. */
  readonly winRate: number | null;
  /** Viewport box of this row's challenge button. */
  readonly buttonBounds: BoundingRect;
  /** Index among the panel's challenge buttons, used to scroll back to it. */
  readonly buttonIndex: number;
  /**
   * Whether the button is currently on screen. The list scrolls and holds ~50
   * teams, so most rows are off-screen and cannot be clicked until scrolled to.
   */
  readonly inViewport: boolean;
}

export interface ArenaPanelState {
  readonly open: boolean;
  readonly attemptsUsed: number | null;
  readonly attemptsLimit: number | null;
  /** Remaining cooldown in ms, 0 when ready. */
  readonly cooldownMs: number | null;
  readonly points: number | null;
  readonly rank: number | null;
  readonly opponents: readonly ArenaOpponent[];
  /** Newest battle-log lines first, as the game orders them. */
  readonly recentLog: readonly string[];
}

export type OpponentStrategy = "lowest-win-rate" | "highest-rank" | "lowest-rank";

/** Opens the arena panel if it is not already open. */
export const openArenaPanel = async (session: BrowserSession): Promise<boolean> => {
  if (await session.isVisible(PET_ARENA_SELECTORS.window)) return true;
  if (!(await session.isVisible(PET_ARENA_SELECTORS.openButton))) return false;
  await session.clickSelector(PET_ARENA_SELECTORS.openButton, { settleMs: 2500 });
  return await session.waitForSelector(PET_ARENA_SELECTORS.window, "visible", 15_000);
};

export const closeArenaPanel = async (session: BrowserSession): Promise<void> => {
  if (await session.isVisible(PET_ARENA_SELECTORS.close)) {
    await session.clickSelector(PET_ARENA_SELECTORS.close, { settleMs: 600 });
  }
};

/**
 * Reads the panel.
 *
 * Labels and values are separate absolutely-positioned elements, so they are
 * paired by vertical position rather than DOM order - the same trick the
 * opponent grid needs, because it is a flat list of cells with no row
 * elements to iterate.
 */
export const readArenaPanel = async (session: BrowserSession): Promise<ArenaPanelState> =>
  session.evaluate((labels: typeof LABELS): ArenaPanelState => {
    const win = document.querySelector("#stage .mc-win.pbt-win");
    const empty: ArenaPanelState = {
      open: false,
      attemptsUsed: null,
      attemptsLimit: null,
      cooldownMs: null,
      points: null,
      rank: null,
      opponents: [],
      recentLog: [],
    };
    if (win === null || win.getBoundingClientRect().width === 0) return empty;

    const clean = (element: Element): string => (element.textContent ?? "").trim().replace(/\s+/g, " ");

    // --- label/value pairs, matched by row ---
    const texts = [...win.querySelectorAll(".pbt-area .pbt-text")].map((element) => ({
      isValue: element.classList.contains("pbt-val"),
      text: clean(element),
      y: element.getBoundingClientRect().y,
    }));
    const valueFor = (label: string): string | null => {
      const labelCell = texts.find((entry) => !entry.isValue && entry.text.startsWith(label));
      if (labelCell === undefined) return null;
      const valueCell = texts.find((entry) => entry.isValue && Math.abs(entry.y - labelCell.y) < 4);
      return valueCell?.text ?? null;
    };

    const attempts = valueFor(labels.attempts);
    const attemptsMatch = attempts === null ? null : /(\d+)\s*\/\s*(\d+)/.exec(attempts);

    const cooldownText = valueFor(labels.cooldown);
    const cooldownMatch = cooldownText === null ? null : /(\d+):(\d+)/.exec(cooldownText);
    const cooldownMs =
      cooldownMatch === null
        ? null
        : (Number.parseInt(cooldownMatch[1] ?? "0", 10) * 60 + Number.parseInt(cooldownMatch[2] ?? "0", 10)) * 1000;

    const pointsText = valueFor(labels.points);
    const rankLabel = texts.find((entry) => entry.text.startsWith(labels.rank))?.text ?? "";
    const rankMatch = /:(\d+)/.exec(rankLabel);

    // --- opponents: the grid is flat cells, so rows are reconstructed by y ---
    const grid = win.querySelector(".pbt-grid");
    const cells = [...(grid?.querySelectorAll("*") ?? [])].filter(
      (element) => element.children.length === 0 && clean(element) !== "",
    );
    const opponents: ArenaOpponent[] = [];
    const buttons = [...(grid?.querySelectorAll(".pbt-fight") ?? [])];
    const gridRect = grid?.getBoundingClientRect() ?? null;
    buttons.forEach((button, buttonIndex) => {
      const buttonRect = button.getBoundingClientRect();
      if (buttonRect.width === 0) return;
      const rowCells = cells
        .filter((cell) => Math.abs(cell.getBoundingClientRect().y - buttonRect.y) < 10 && cell !== button)
        .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
        .map(clean);

      const rate = rowCells.find((cell) => /^\d+%$/.test(cell));
      const centreY = buttonRect.y + buttonRect.height / 2;
      const onScreen =
        centreY >= 0 &&
        centreY <= window.innerHeight &&
        (gridRect === null || (centreY >= gridRect.y && centreY <= gridRect.y + gridRect.height));

      opponents.push({
        rank: rowCells[0] !== undefined && /^\d+$/.test(rowCells[0]) ? Number.parseInt(rowCells[0], 10) : null,
        teamName: rowCells[1] ?? "",
        ownerName: rowCells[2] ?? "",
        winRate: rate === undefined ? null : Number.parseInt(rate, 10),
        buttonBounds: {
          x: buttonRect.x,
          y: buttonRect.y,
          width: buttonRect.width,
          height: buttonRect.height,
        },
        buttonIndex,
        inViewport: onScreen,
      });
    });

    const recentLog = ((win.querySelector(".pbt-log") as HTMLElement | null)?.innerText ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .slice(0, 5);

    return {
      open: true,
      attemptsUsed: attemptsMatch === null ? null : Number.parseInt(attemptsMatch[1] ?? "", 10),
      attemptsLimit: attemptsMatch === null ? null : Number.parseInt(attemptsMatch[2] ?? "", 10),
      cooldownMs,
      points: pointsText === null ? null : Number.parseInt(pointsText.replace(/\D/g, ""), 10),
      rank: rankMatch === null ? null : Number.parseInt(rankMatch[1] ?? "", 10),
      opponents,
      recentLog,
    };
  }, LABELS);

/**
 * Picks an opponent.
 *
 * `lowest-rank` is the default: the bottom of the ladder is the steadiest way
 * to spend a limited daily allowance, and a loss still pays 3 points. Note
 * that the listed win rate is that team's own record, not a prediction about
 * this match, so `lowest-win-rate` is a weaker signal than it looks.
 */
export const chooseOpponent = (
  opponents: readonly ArenaOpponent[],
  strategy: OpponentStrategy = "lowest-rank",
): ArenaOpponent | null => {
  const candidates = opponents.filter((opponent) => opponent.buttonBounds.width > 0);
  if (candidates.length === 0) return null;

  switch (strategy) {
    case "lowest-win-rate": {
      const rated = candidates.filter((opponent) => opponent.winRate !== null);
      if (rated.length === 0) return candidates[0] ?? null;
      return rated.reduce((best, current) => ((current.winRate ?? 100) < (best.winRate ?? 100) ? current : best));
    }
    case "highest-rank":
      return candidates.reduce((best, current) => ((current.rank ?? 1e9) < (best.rank ?? 1e9) ? current : best));
    case "lowest-rank":
      return candidates.reduce((best, current) => ((current.rank ?? -1) > (best.rank ?? -1) ? current : best));
  }
};

/**
 * Scrolls a chosen opponent's challenge button into view and re-reads its box.
 *
 * The ladder holds around fifty teams in a scrolling list, so most rows are
 * off-screen. Clicking an off-screen coordinate would fail the hit test - as
 * it did the first time this ran against the live game - so the row has to be
 * brought on screen the same way a player would.
 */
export const scrollOpponentIntoView = async (
  session: BrowserSession,
  opponent: ArenaOpponent,
): Promise<ArenaOpponent | null> => {
  const moved = await session.evaluate((buttonIndex: number): boolean => {
    const button = document
      .querySelector("#stage .mc-win.pbt-win .pbt-grid")
      ?.querySelectorAll(".pbt-fight")[buttonIndex];
    if (button === undefined) return false;
    button.scrollIntoView({ block: "center", inline: "nearest" });
    return true;
  }, opponent.buttonIndex);
  if (!moved) return null;

  await session.wait(400);
  const panel = await readArenaPanel(session);
  const refreshed = panel.opponents.find((entry) => entry.buttonIndex === opponent.buttonIndex);
  return refreshed !== undefined && refreshed.inViewport ? refreshed : null;
};

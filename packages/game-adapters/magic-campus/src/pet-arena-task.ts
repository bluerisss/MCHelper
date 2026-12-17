import { planElementClick, executeClick } from "@gamepilot/browser-runtime";
import type {
  AutomationTask,
  TaskContext,
  TaskProbe,
  TaskResult,
  UiElementInfo,
} from "@gamepilot/core";
import type { MagicCampusAdapter } from "./adapter";
import {
  chooseOpponent,
  closeArenaPanel,
  openArenaPanel,
  readArenaPanel,
  scrollOpponentIntoView,
  type ArenaPanelState,
  type OpponentStrategy,
} from "./pet-arena";

export interface PetArenaTaskOptions {
  readonly adapter: MagicCampusAdapter;
  readonly strategy?: OpponentStrategy;
  /** Leave the panel open between runs. Default false - tidier for a long session. */
  readonly keepPanelOpen?: boolean;
}

/**
 * One pet-arena challenge per invocation.
 *
 * The game enforces both limits itself - a ten-minute cooldown and twenty
 * challenges a day - so this reads those numbers and refuses to act when
 * either says no. The scheduler's own quota is a second line of defence, not
 * the primary control.
 *
 * Deliberately one challenge per call: there is no inner loop that could run
 * away if a selector changes or the panel stops updating.
 */
export class PetArenaTask implements AutomationTask {
  public readonly id = "pet-arena";
  public readonly displayName = "Đấu pet (pet arena)";
  /** Matches the cooldown the game shows after a challenge. */
  public readonly minIntervalMs = 10 * 60 * 1000;
  public readonly dailyLimit = 20;

  readonly #adapter: MagicCampusAdapter;
  readonly #strategy: OpponentStrategy;
  readonly #keepPanelOpen: boolean;

  public constructor(options: PetArenaTaskOptions) {
    this.#adapter = options.adapter;
    this.#strategy = options.strategy ?? "lowest-rank";
    this.#keepPanelOpen = options.keepPanelOpen ?? false;
  }

  public async probe(context: TaskContext): Promise<TaskProbe> {
    const panel = await this.#openPanel(context);
    if (panel === null) {
      return notReady("the pet arena panel could not be opened (is the character in the world?)");
    }

    const probe = evaluatePanel(panel);
    if (!this.#keepPanelOpen && !probe.ready) await closeArenaPanel(context.session);
    return probe;
  }

  public async run(context: TaskContext): Promise<TaskResult> {
    const startedAt = new Date().toISOString();
    const started = Date.now();
    const finish = (
      outcome: TaskResult["outcome"],
      detail: string,
      before: ArenaPanelState | null,
      after: ArenaPanelState | null,
    ): TaskResult => ({
      taskId: this.id,
      accountId: context.account.id,
      outcome,
      detail,
      startedAt,
      durationMs: Date.now() - started,
      before: before === null ? null : summarise(before),
      after: after === null ? null : summarise(after),
      cooldownMs: after?.cooldownMs ?? before?.cooldownMs ?? null,
    });

    const before = await this.#openPanel(context);
    if (before === null) return finish("blocked", "pet arena panel unavailable", null, null);

    const readiness = evaluatePanel(before);
    if (!readiness.ready) {
      if (!this.#keepPanelOpen) await closeArenaPanel(context.session);
      return finish("skipped", readiness.reason, before, null);
    }

    const chosen = chooseOpponent(before.opponents, this.#strategy);
    if (chosen === null) {
      if (!this.#keepPanelOpen) await closeArenaPanel(context.session);
      return finish("blocked", "no challengeable opponent in the list", before, null);
    }

    // Most of the ladder is scrolled out of sight, so bring the row on screen
    // and re-read its box before building a click plan from it.
    const opponent = chosen.inViewport ? chosen : await scrollOpponentIntoView(context.session, chosen);
    if (opponent === null) {
      if (!this.#keepPanelOpen) await closeArenaPanel(context.session);
      return finish(
        "blocked",
        `could not bring ${chosen.ownerName} (rank ${String(chosen.rank ?? "?")}) into view`,
        before,
        null,
      );
    }

    // Route the click through the same safety chain as everything else: the
    // button is resolved from the live DOM and hit-tested before it is pressed.
    const target: UiElementInfo = {
      key: `pet-arena.challenge.${opponent.ownerName}`,
      selector: ".pbt-fight",
      exists: true,
      visible: true,
      interactive: true,
      bounds: opponent.buttonBounds,
      text: "Khiêu chiến",
      hitTestPasses: true,
      coveredBy: null,
    };

    const plan = await planElementClick(
      context.session,
      target,
      `pet-arena-${context.account.id}-${String(Date.now())}`,
    );
    if (plan.hitTarget === null || !/khiêu chiến/i.test(plan.hitTarget.textSample)) {
      if (!this.#keepPanelOpen) await closeArenaPanel(context.session);
      return finish(
        "blocked",
        `refused: the point resolves to "${plan.hitTarget?.textSample ?? "nothing"}", not a challenge button`,
        before,
        null,
      );
    }

    await executeClick(
      context.session,
      plan,
      { confirmed: true, authorizedBy: `task:${this.id}` },
      3000,
    );

    const after = await readArenaPanel(context.session);
    if (!this.#keepPanelOpen) await closeArenaPanel(context.session);

    const spent =
      before.attemptsUsed !== null && after.attemptsUsed !== null && after.attemptsUsed > before.attemptsUsed;

    // Only quote a log line that was not already there. The log lags the
    // counter by a moment, and reporting a stale line would name the previous
    // opponent as though it were this match's result.
    const previous = new Set(before.recentLog);
    const fresh = after.recentLog.find((line) => !previous.has(line));
    const detail =
      `challenged ${opponent.ownerName} (rank ${String(opponent.rank ?? "?")}, ` +
      `win rate ${String(opponent.winRate ?? "?")}%)` +
      `${fresh === undefined ? "" : ` - ${fresh}`}`;

    // Only claim success when the game's own counter moved.
    return spent
      ? finish("performed", detail, before, after)
      : finish("failed", `${detail} - but the attempt counter did not advance`, before, after);
  }

  async #openPanel(context: TaskContext): Promise<ArenaPanelState | null> {
    if (!(await this.#adapter.ensureWorld(context.session))) return null;
    // Clear anything covering the HUD, but never the arena panel itself.
    await this.#adapter.dismissModals(context.session, { keep: ".pbt-win" });
    if (!(await openArenaPanel(context.session))) return null;
    return await readArenaPanel(context.session);
  }
}

const notReady = (reason: string): TaskProbe => ({
  ready: false,
  reason,
  usedToday: null,
  limitToday: null,
  cooldownMs: null,
});

/** Turns the panel's own numbers into a go/no-go decision. */
const evaluatePanel = (panel: ArenaPanelState): TaskProbe => {
  const used = panel.attemptsUsed;
  const limit = panel.attemptsLimit;
  const cooldownMs = panel.cooldownMs;

  if (cooldownMs !== null && cooldownMs > 0) {
    return {
      ready: false,
      reason: `cooldown running (${formatClock(cooldownMs)} left)`,
      usedToday: used,
      limitToday: limit,
      cooldownMs,
    };
  }
  if (used !== null && limit !== null && used >= limit) {
    return {
      ready: false,
      reason: `game báo đã dùng hết lượt (${String(used)}/${String(limit)})`,
      usedToday: used,
      limitToday: limit,
      cooldownMs: null,
      // The game's own counter is the authority here, so this is final.
      exhausted: true,
    };
  }
  if (panel.opponents.length === 0) {
    return { ready: false, reason: "opponent list is empty", usedToday: used, limitToday: limit, cooldownMs: null };
  }
  return {
    ready: true,
    reason: `ready - ${String(used ?? "?")}/${String(limit ?? "?")} used, ${String(panel.opponents.length)} opponents listed`,
    usedToday: used,
    limitToday: limit,
    cooldownMs: 0,
  };
};

const summarise = (panel: ArenaPanelState): Record<string, string> => ({
  attempts: `${String(panel.attemptsUsed ?? "?")}/${String(panel.attemptsLimit ?? "?")}`,
  cooldown: panel.cooldownMs === null ? "?" : formatClock(panel.cooldownMs),
  points: String(panel.points ?? "?"),
  rank: String(panel.rank ?? "?"),
});

const formatClock = (ms: number): string => {
  const total = Math.round(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

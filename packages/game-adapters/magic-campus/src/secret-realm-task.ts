import type { AutomationTask, TaskContext, TaskProbe, TaskResult } from "@gamepilot/core";
import type { MagicCampusAdapter } from "./adapter";
import {
  DAILY_ROLLS,
  closeSecretRealm,
  noticeWaitMs,
  openAutoDialog,
  openSecretRealm,
  readSecretRealm,
  startAuto,
  stopAuto,
  type SecretRealmState,
} from "./secret-realm";

export interface SecretRealmTaskOptions {
  readonly adapter: MagicCampusAdapter;
}

/** One roll's countdown, measured live at 1:58. */
const ROLL_MS = 2 * 60 * 1000;

/**
 * Mạo Hiểm Bí Cảnh, run on the game's own auto.
 *
 * The game does the work: a batch of N rolls, one every two minutes, so a
 * full day's 25 rolls takes about 50 minutes. This task only sets the batch
 * up and then watches.
 *
 * **The board has to stay open while it rolls.** Measured: with `.sth-root`
 * closed the countdown stalls and restarts on reopen - no roll is spent. But
 * the board also covers the screen, so no other task can open its own panel
 * meanwhile. It is therefore held open for exactly as long as it is earning:
 * a batch in progress, or a start about to happen. Anything else - done for
 * the day, waiting out a debuff, nothing to do - closes it.
 */
export class SecretRealmTask implements AutomationTask {
  public readonly id = "secret-realm";
  public readonly displayName = "Mạo hiểm bí cảnh";
  /** Short, so a batch that stops early is picked up on the next pass. */
  public readonly minIntervalMs = ROLL_MS;
  /** Worst case one restart per roll; the real limit is the dice. */
  public readonly dailyLimit = DAILY_ROLLS;

  readonly #adapter: MagicCampusAdapter;
  /** Last log text seen per account, so only new lines are reported. */
  readonly #seenLog = new Map<string, string>();

  public constructor(options: SecretRealmTaskOptions) {
    this.#adapter = options.adapter;
  }

  public async probe(context: TaskContext): Promise<TaskProbe> {
    if (!(await this.#adapter.ensureWorld(context.session))) {
      return { ready: false, reason: "chưa vào được thế giới", usedToday: null, limitToday: null, cooldownMs: null };
    }
    const state = await this.#open(context);
    if (state === null) {
      return { ready: false, reason: "không mở được Mạo Hiểm Bí Cảnh", usedToday: null, limitToday: null, cooldownMs: null };
    }
    // Everything below either keeps the board (it is rolling, or `run` is
    // about to follow - `gate` has already allowed this pass) or closes it.

    this.#reportLog(context, state);
    // The dice counter is the day's budget running down, so what is left
    // gives what has been used - the dialog's own `max` only mirrors it.
    const used = state.dice === null ? null : DAILY_ROLLS - state.dice;

    // The dice are the day's real budget, so they settle exhaustion first -
    // including while the dialog still claims to be running.
    if (state.dice !== null && state.dice <= 0) {
      // Done for the day: give the screen back to the other tasks.
      await closeSecretRealm(context.session);
      return {
        ready: false,
        reason: "đã hết lượt xí ngầu hôm nay",
        usedToday: used,
        limitToday: DAILY_ROLLS,
        cooldownMs: null,
        exhausted: true,
      };
    }

    if (isStuck(state)) {
      context.logger.warn("auto đang chạy nhưng còn 0 lượt - khởi động lại");
      return {
        ready: true,
        reason: "đang chạy nhưng còn 0 lượt - cần khởi động lại",
        usedToday: used,
        limitToday: DAILY_ROLLS,
        cooldownMs: 0,
      };
    }

    if (state.auto.running) {
      const left = state.auto.remaining;
      return {
        ready: false,
        reason: `đang chạy${left === null ? "" : ` - còn ${String(left)} lượt`}${
          state.auto.countdown === null ? "" : `, lượt sau ${state.auto.countdown}`
        }`,
        usedToday: used,
        limitToday: DAILY_ROLLS,
        cooldownMs: countdownMs(state.auto.countdown) ?? ROLL_MS,
      };
    }

    // The board refuses to roll while it is announcing something - an
    // immobilising debuff, say. Waiting is the answer, not another attempt,
    // and nothing is earned meanwhile, so the screen goes back.
    if (state.notice !== null) {
      await closeSecretRealm(context.session);
      return {
        ready: false,
        reason: state.notice,
        usedToday: used,
        limitToday: DAILY_ROLLS,
        cooldownMs: noticeWaitMs(state.notice) ?? ROLL_MS,
      };
    }

    return {
      ready: true,
      reason: state.dice === null ? "sẵn sàng" : `còn ${String(state.dice)} lượt xí ngầu`,
      usedToday: used,
      limitToday: DAILY_ROLLS,
      cooldownMs: 0,
    };
  }

  public async run(context: TaskContext): Promise<TaskResult> {
    const startedAt = new Date().toISOString();
    const started = Date.now();

    const finish = (
      outcome: TaskResult["outcome"],
      detail: string,
      before: SecretRealmState | null,
      after: SecretRealmState | null,
      cooldownMs: number | null = ROLL_MS,
    ): TaskResult => ({
      taskId: this.id,
      accountId: context.account.id,
      outcome,
      detail,
      startedAt,
      durationMs: Date.now() - started,
      before: before === null ? null : summarise(before),
      after: after === null ? null : summarise(after),
      cooldownMs,
    });

    if (!(await this.#adapter.ensureWorld(context.session))) {
      return finish("blocked", "chưa vào được thế giới", null, null);
    }
    const before = await this.#open(context);
    if (before === null) return finish("blocked", "không mở được Mạo Hiểm Bí Cảnh", null, null);
    // From here the board is open; every path out either starts a batch - and
    // leaves it open to roll - or closes it again.

    this.#reportLog(context, before);

    if (before.dice !== null && before.dice <= 0) {
      await closeSecretRealm(context.session);
      return finish("skipped", "đã hết lượt xí ngầu hôm nay", before, before, null);
    }

    const notes: string[] = [];
    // A batch already under way has to be stopped before the count can be
    // raised - the input only exists in the idle state.
    if (before.auto.running) {
      if (!(await stopAuto(context.session))) {
        await closeSecretRealm(context.session);
        return finish("blocked", "đang chạy nhưng không dừng được để đặt lại số lượt", before, null);
      }
      notes.push(
        isStuck(before)
          ? "lượt cũ kẹt ở 0 - đã dừng"
          : `đã dừng lượt cũ (còn ${String(before.auto.remaining ?? 0)})`,
      );
    }

    // As many as the game will take: its own input cap, bounded by the dice
    // actually left today.
    const wanted = Math.min(before.auto.maxRuns, before.dice ?? before.auto.maxRuns);
    const outcome = await startAuto(context.session, wanted);
    const after = await readSecretRealm(context.session);

    if (!outcome.started) {
      // Nothing is rolling, so the board has no claim on the screen.
      await closeSecretRealm(context.session);
      // A refusal the game explained is a condition to wait out, not a fault.
      const blocked = after.notice !== null;
      return finish(
        blocked ? "blocked" : "failed",
        [outcome.reason, ...notes].join("; "),
        before,
        after,
        blocked ? (noticeWaitMs(after.notice) ?? ROLL_MS) : ROLL_MS,
      );
    }

    const runs = outcome.runs ?? wanted;
    notes.unshift(`đặt ${String(runs)} lượt`);
    // Leave the board open on purpose: the auto stalls the moment it closes.
    return finish(
      "performed",
      `${notes.join("; ")} - mỗi lượt ~2 phút, dự kiến ${String(Math.round((runs * ROLL_MS) / 60000))} phút`,
      before,
      after,
      runs * ROLL_MS,
    );
  }

  /**
   * Hands the screen back when the loop ends.
   *
   * The board is deliberately left open between passes while a batch rolls,
   * so stopping the task has to close it - otherwise it sits there covering
   * the game and no other task on this account can open its own panel.
   */
  public async release(context: TaskContext): Promise<void> {
    await closeSecretRealm(context.session);
  }

  /** Opens the board, and the auto dialog with it, so state is readable. */
  async #open(context: TaskContext): Promise<SecretRealmState | null> {
    await this.#adapter.dismissModals(context.session, { keep: ".sth-autowin" });
    if (!(await openSecretRealm(context.session))) return null;
    await openAutoDialog(context.session);
    return await readSecretRealm(context.session);
  }

  /**
   * Forwards whatever the game wrote in the dialog's own log.
   *
   * Nothing here judges what is normal - the game's wording is passed through
   * so an operator reading the panel sees what the game said, once.
   */
  #reportLog(context: TaskContext, state: SecretRealmState): void {
    if (state.notice !== null) {
      const key = `${context.account.id}:notice`;
      if (this.#seenLog.get(key) !== state.notice) {
        this.#seenLog.set(key, state.notice);
        context.logger.warn(`bàn cờ báo: ${state.notice.slice(0, 300)}`);
      }
    }

    const text = state.auto.log.trim();
    if (text === "") return;
    const seen = this.#seenLog.get(context.account.id) ?? "";
    if (text === seen) return;

    const fresh = text.startsWith(seen) && seen !== "" ? text.slice(seen.length).trim() : text;
    this.#seenLog.set(context.account.id, text);
    if (fresh !== "") context.logger.info(`game báo: ${fresh.slice(0, 300)}`);
  }
}

/**
 * A batch that claims to be running with nothing left to run.
 *
 * The countdown keeps cycling but no roll is ever spent, so the board would
 * sit there until midnight. Only a stop-and-restart clears it. An unreadable
 * count is not treated as stuck - that would restart a healthy batch.
 */
const isStuck = (state: SecretRealmState): boolean =>
  state.auto.running && state.auto.remaining !== null && state.auto.remaining <= 0;

/** `"1:58"` → milliseconds. */
const countdownMs = (text: string | null): number | null => {
  if (text === null) return null;
  const match = /^(\d+):(\d{2})$/.exec(text.trim());
  if (match === null) return null;
  return (Number.parseInt(match[1] ?? "0", 10) * 60 + Number.parseInt(match[2] ?? "0", 10)) * 1000;
};

const summarise = (state: SecretRealmState): Record<string, string> => ({
  dice: state.dice === null ? "?" : `còn ${String(state.dice)}`,
  auto: state.auto.running ? `đang chạy (còn ${String(state.auto.remaining ?? 0)})` : "nghỉ",
  countdown: state.auto.countdown ?? "-",
  ...(state.notice === null ? {} : { notice: state.notice }),
});

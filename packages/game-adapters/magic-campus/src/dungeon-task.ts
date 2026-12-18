import type {
  AutomationTask,
  TaskContext,
  TaskProbe,
  TaskResult,
  TaskStateStore,
} from "@gamepilot/core";
import type { MagicCampusAdapter } from "./adapter";
import { TICKETS_PER_DUNGEON } from "./dungeon";
import {
  closeAutoDungeonPanel,
  closeDungeonBoard,
  collectFinished,
  declineCost,
  leaveNpc,
  openAutoDungeonPanel,
  openDungeonBoard,
  readAutoDungeonPanel,
  readDungeonTable,
  readNpcQuests,
  type NpcQuest,
  sameDungeon,
  startAutoDungeon,
  stepNpcQuest,
  travelToDungeonNpc,
  type AutoDungeonPanel,
} from "./dungeon";

/** Per-dungeon daily cap, as specified by the operator. */
export const RUNS_PER_DUNGEON_PER_DAY = 3;

const counterKey = (dungeonName: string): string => `dungeon:${dungeonName}`;

export interface DailyDungeonTaskOptions {
  readonly adapter: MagicCampusAdapter;
  readonly stateStore: TaskStateStore;
}

/** Settings the control panel saves for this task, per account. */
export interface DungeonSelection {
  /** Dungeon names the operator ticked. Empty means "do nothing". */
  readonly dungeons: readonly string[];
}

export const readSelection = (options: Readonly<Record<string, unknown>>): DungeonSelection => {
  const raw = options["dungeons"];
  if (!Array.isArray(raw)) return { dungeons: [] };
  return { dungeons: raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "") };
};

/**
 * Daily dungeons: collect tickets from the NPC, then run them on auto.
 *
 * Dungeons **do** run concurrently - verified with two counting down at once.
 * What actually gates a run is the ticket: each start consumes one, and
 * without one the start silently does nothing (no timer, no book spent).
 *
 * A ticket needs the full `Nhận → Xong` cycle at the NPC, and three per
 * dungeon per day is the game's own cap: once collected, that dungeon's quest
 * stops being offered, which is how completion is detected.
 *
 * The per-dungeon run count is tracked locally because the panel shows a timer
 * but no counter - the opposite of the pet arena, where the game's own numbers
 * are authoritative.
 */
export class DailyDungeonTask implements AutomationTask {
  public readonly id = "daily-dungeon";
  public readonly displayName = "Phụ bản hằng ngày";
  /** A sweep is cheap; this is how often finished dungeons get restarted. */
  public readonly minIntervalMs = 30 * 60 * 1000;
  /** Ceiling on sweeps, not on dungeon runs. */
  public readonly dailyLimit = 60;
  /** The operator picks which dungeons to run. */
  public readonly configurable = true;
  public readonly optionsSchema = { choicesKey: "dungeons" } as const;

  readonly #adapter: MagicCampusAdapter;
  readonly #state: TaskStateStore;

  public constructor(options: DailyDungeonTaskOptions) {
    this.#adapter = options.adapter;
    this.#state = options.stateStore;
  }

  public async probe(context: TaskContext): Promise<TaskProbe> {
    const selection = readSelection(context.options);
    if (selection.dungeons.length === 0) {
      return notReady("chưa chọn phụ bản nào - tích ở phần Phụ bản trên thẻ tài khoản");
    }
    if (!(await this.#adapter.ensureWorld(context.session))) {
      return notReady("chưa vào được thế giới");
    }

    const remaining = this.#remaining(context, selection.dungeons);
    if (remaining.length === 0) {
      return {
        ready: false,
        reason: `đã chạy đủ ${String(RUNS_PER_DUNGEON_PER_DAY)} lần cho mọi phụ bản đã chọn`,
        usedToday: this.#totalRuns(context, selection.dungeons),
        limitToday: selection.dungeons.length * RUNS_PER_DUNGEON_PER_DAY,
        cooldownMs: null,
        // Nothing resets before midnight, so there is no point waking again.
        exhausted: true,
      };
    }

    await this.#adapter.dismissModals(context.session, { keep: ".auto-task" });
    if (!(await openAutoDungeonPanel(context.session))) {
      return notReady("không mở được bảng Tự động hoàn thành phụ bản");
    }
    const panel = await readAutoDungeonPanel(context.session);
    const { startable, running, missing } = this.#classify(panel, remaining);
    const finished = panel.cards.filter((card) => card.finished);
    await closeAutoDungeonPanel(context.session);

    const used = this.#totalRuns(context, selection.dungeons);
    const limit = selection.dungeons.length * RUNS_PER_DUNGEON_PER_DAY;

    if (finished.length > 0 || startable.length > 0) {
      const what: string[] = [];
      if (finished.length > 0) what.push(`thưởng chờ nhận: ${finished.map((card) => card.name).join(", ")}`);
      if (startable.length > 0) what.push(`sẵn sàng: ${startable.join(", ")}`);
      return { ready: true, reason: what.join("; "), usedToday: used, limitToday: limit, cooldownMs: 0 };
    }

    const why: string[] = [];
    if (running.length > 0) why.push(`đang chạy: ${running.join(", ")}`);
    if (missing.length > 0) why.push(`không có thẻ tự động: ${missing.join(", ")}`);
    if (!panel.open) why.push("không đọc được bảng");
    return {
      ready: false,
      reason: why.join("; ") || "không có phụ bản nào khởi động được",
      usedToday: used,
      limitToday: limit,
      cooldownMs: running.length > 0 ? this.minIntervalMs : null,
    };
  }

  public async run(context: TaskContext): Promise<TaskResult> {
    const startedAt = new Date().toISOString();
    const started = Date.now();
    const selection = readSelection(context.options);
    const finish = (
      outcome: TaskResult["outcome"],
      detail: string,
      before: AutoDungeonPanel | null,
      after: AutoDungeonPanel | null,
    ): TaskResult => ({
      taskId: this.id,
      accountId: context.account.id,
      outcome,
      detail,
      startedAt,
      durationMs: Date.now() - started,
      before: before === null ? null : summarise(before),
      after: after === null ? null : summarise(after),
      cooldownMs: this.minIntervalMs,
    });

    if (selection.dungeons.length === 0) return finish("skipped", "chưa chọn phụ bản nào", null, null);
    if (!(await this.#adapter.ensureWorld(context.session))) {
      return finish("blocked", "chưa vào được thế giới", null, null);
    }

    const notes: string[] = [];

    // Phase 1: make sure the character holds the quests. The NPC only lists
    // quests not yet taken, so this settles itself once a day and is a no-op
    // afterwards.
    const { tickets, notes: questNotes } = await this.#collectTickets(context, selection.dungeons);
    notes.push(...questNotes);
    if (tickets.length > 0) notes.push(`nhận ${String(tickets.length)} vé: ${[...new Set(tickets)].join(", ")}`);

    // Phase 2: start whatever is idle and still under its daily cap.
    await this.#adapter.dismissModals(context.session, { keep: ".auto-task" });
    if (!(await openAutoDungeonPanel(context.session))) {
      return finish("blocked", "không mở được bảng Tự động hoàn thành phụ bản", null, null);
    }
    let before = await readAutoDungeonPanel(context.session);

    // Collect any finished reward first: it occupies the single run slot.
    const collected: string[] = [];
    for (const card of before.cards.filter((entry) => entry.finished)) {
      if (await collectFinished(context.session, card)) collected.push(card.name);
    }
    if (collected.length > 0) {
      notes.push(`nhận thưởng: ${collected.join(", ")}`);
      await context.session.wait(1200);
      before = await readAutoDungeonPanel(context.session);
    }

    const { startable, running, missing } = this.#classify(before, this.#remaining(context, selection.dungeons));
    if (missing.length > 0) notes.push(`không có thẻ tự động: ${missing.join(", ")}`);

    if (running.length > 0) notes.push(`đang chạy sẵn: ${running.join(", ")}`);

    // Dungeons run concurrently, so every idle one under its cap is started.
    const launched: string[] = [];
    const costs: string[] = [];
    for (const name of startable) {
      const card = before.cards.find((entry) => entry.name === name);
      if (card === undefined) continue;
      const outcome = await startAutoDungeon(context.session, card);
      if (outcome.started) {
        launched.push(name);
        if (outcome.cost !== null) costs.push(`${name}: ${outcome.cost}`);
      } else {
        notes.push(`${name} - ${outcome.reason}`);
        // A dialog left open would cover the next card's button.
        await declineCost(context.session);
      }
    }
    if (costs.length > 0) notes.push(`chi phí: ${costs.join("; ")}`);

    // The timer takes a moment to appear after a start is accepted.
    await context.session.wait(2500);
    const after = await readAutoDungeonPanel(context.session);
    await closeAutoDungeonPanel(context.session);

    if (launched.length === 0) {
      const acted = tickets.length > 0 || collected.length > 0;
      const detail = [...notes, "chưa khởi động phụ bản nào"].join("; ");
      return finish(acted ? "performed" : "skipped", detail, before, after);
    }

    // Trust the panel, not the click: pressing the button and confirming the
    // cost does not guarantee a run started, and quota must only be spent on
    // dungeons the game is actually counting down.
    const confirmed = launched.filter((name) => after.cards.find((card) => card.name === name)?.running === true);
    for (const name of confirmed) {
      await this.#state.bump(context.account.id, this.id, counterKey(name));
    }
    const rejected = launched.filter((name) => !confirmed.includes(name));
    if (rejected.length > 0) {
      // Almost always a missing ticket: without one the start is ignored
      // outright, and nothing is spent. When the NPC has also stopped
      // offering that quest there is no way to get another today, so the
      // dungeon is retired for the day rather than retried every five minutes.
      const noMoreTickets = rejected.filter(
        (name) => !tickets.some((ticket) => sameDungeon(ticket, name)),
      );
      for (const name of noMoreTickets) {
        const already = this.#state.get(context.account.id, this.id).counters[counterKey(name)] ?? 0;
        if (already < RUNS_PER_DUNGEON_PER_DAY) {
          await this.#state.bump(
            context.account.id,
            this.id,
            counterKey(name),
            RUNS_PER_DUNGEON_PER_DAY - already,
          );
        }
      }
      notes.push(
        `game không khởi động: ${rejected.join(", ")} (hết vé phụ bản hôm nay)`,
      );
    }

    const detail = [
      confirmed.length > 0 ? `đã khởi động: ${confirmed.join(", ")}` : "không phụ bản nào chạy",
      ...notes,
    ].join("; ");
    const acted = confirmed.length > 0 || tickets.length > 0 || collected.length > 0;
    return finish(acted ? "performed" : "failed", detail, before, after);
  }

  /** Dungeon names still under the per-dungeon daily cap. */
  #remaining(context: TaskContext, selected: readonly string[]): readonly string[] {
    const counters = this.#state.get(context.account.id, this.id).counters;
    return selected.filter((name) => (counters[counterKey(name)] ?? 0) < RUNS_PER_DUNGEON_PER_DAY);
  }

  #totalRuns(context: TaskContext, selected: readonly string[]): number {
    const counters = this.#state.get(context.account.id, this.id).counters;
    return selected.reduce((sum, name) => sum + (counters[counterKey(name)] ?? 0), 0);
  }

  /**
   * Splits the remaining dungeons by why each can or cannot be started.
   *
   * A finished card counts as neither: its reward is collected separately,
   * and only then does its slot free up.
   *
   * Kept separate from a plain filter because the three cases need different
   * messages: a dungeon with no card is not the same as one mid-run, and
   * reporting both as "already running" sends the operator looking in the
   * wrong place. Not every dungeon on the quest board has an auto-complete
   * card - "Ảo Ma Tháp" is listed by the NPC but has none.
   */
  #classify(
    panel: AutoDungeonPanel,
    remaining: readonly string[],
  ): { readonly startable: readonly string[]; readonly running: readonly string[]; readonly missing: readonly string[] } {
    const startable: string[] = [];
    const running: string[] = [];
    const missing: string[] = [];
    for (const name of remaining) {
      const card = panel.cards.find((entry) => entry.name === name);
      if (card === undefined || card.buttonBounds === null) missing.push(name);
      else if (card.running) running.push(name);
      else if (!card.finished) startable.push(name);
    }
    return { startable, running, missing };
  }

  /**
   * Walks to the quest NPC and collects every ticket still available.
   *
   * A ticket is two presses, not one: the quest is taken ("!" → "Nhận") and
   * then handed in ("?" → "Xong"), and each press closes the dialogs, so the
   * NPC is reopened between steps. Both marks are actionable - an earlier
   * version only looked for "!", which skipped every quest waiting to be
   * handed in and therefore collected nothing at all.
   *
   * Three tickets per dungeon is the game's own cap: once reached it stops
   * listing that quest, which is how completion is detected rather than by
   * counting locally.
   *
   * One trip covers every selected dungeon: the dialog lists them together.
   */
  async #collectTickets(
    context: TaskContext,
    selected: readonly string[],
  ): Promise<{ readonly tickets: readonly string[]; readonly notes: readonly string[] }> {
    const notes: string[] = [];
    const tickets: string[] = [];

    if (!(await openDungeonBoard(context.session))) return { tickets, notes };
    const table = await readDungeonTable(context.session);

    // A quest above the character's level is offered but cannot be taken, so
    // it would otherwise look like a dungeon the task simply skipped. Name it.
    const level = (await this.#adapter.readHud(context.session)).character?.level ?? null;
    const tooHigh = new Set<string>();
    if (level !== null) {
      for (const name of selected) {
        const required = table.find((entry) => sameDungeon(entry.name, name))?.requiredLevel ?? null;
        // A dungeon the board does not list (Thám Hiểm Di Tích) states no
        // level, and an unknown requirement is not grounds for skipping it.
        if (required !== null && required > level) {
          tooHigh.add(name);
          notes.push(`${name}: cần cấp ${String(required)}, nhân vật đang cấp ${String(level)}`);
        }
      }
    }
    const reachableSelection = selected.filter((name) => !tooHigh.has(name));
    if (reachableSelection.length === 0) {
      await closeDungeonBoard(context.session);
      notes.push("không có phụ bản nào trong tầm cấp độ");
      return { tickets, notes };
    }

    // Any reachable row goes to the same NPC, so any one of them is a route.
    const route = table.find((entry) => entry.reachable);
    if (route === undefined) {
      await closeDungeonBoard(context.session);
      notes.push("không có hàng nào trên bảng để đi tới NPC");
      return { tickets, notes };
    }
    if (!(await travelToDungeonNpc(context.session, route.name))) {
      await closeDungeonBoard(context.session);
      // Measured: the character walks over but the NPC stays silent once it
      // has no quest this character can act on - every quest either taken to
      // its daily cap or gated above the character's level. It is not a
      // travel failure, and retrying today will not change it.
      notes.push("NPC không mở hội thoại - thường là đã hết quest nhận được hôm nay");
      return { tickets, notes };
    }

    // Two presses per ticket, three tickets per dungeon, plus slack for a
    // quest found already half-done and for a press that has to be retried
    // on the next lap.
    const maxSteps = reachableSelection.length * (TICKETS_PER_DUNGEON * 2 + 4);
    const exhausted = new Set<string>();
    let stoppedBecause: "finished" | "steps" | "npc" = "steps";
    let lastOffered: readonly NpcQuest[] = [];

    let step = 0;
    for (; step < maxSteps; step += 1) {
      if (!(await this.#reopenNpc(context, route.name))) {
        stoppedBecause = "npc";
        break;
      }

      const offered = await readNpcQuests(context.session);
      lastOffered = offered;
      const target = offered.find(
        (quest) =>
          quest.available &&
          reachableSelection.some((name) => sameDungeon(name, quest.dungeonName)) &&
          !exhausted.has(quest.dungeonName),
      );
      if (target === undefined) {
        stoppedBecause = "finished";
        break;
      }

      const pressed = await stepNpcQuest(context.session, target.label);
      if (pressed === null) {
        exhausted.add(target.dungeonName);
        notes.push(`không thao tác được quest ${target.dungeonName}`);
        continue;
      }
      // "Xong" is the hand-in, so that is the press that yields a ticket.
      if (/xong/i.test(pressed)) tickets.push(target.dungeonName);
    }

    // What the NPC last offered decides whether a dungeon with no tickets is
    // genuinely finished or was simply never reached. Re-opening the dialog
    // just to ask would cost a full travel timeout whenever it has nothing
    // left to say, so the final read from the loop is used instead.
    const remaining = lastOffered;

    await leaveNpc(context.session);
    await closeDungeonBoard(context.session);

    if (stoppedBecause === "steps") {
      notes.push(`dừng sau ${String(step)} thao tác (chạm trần an toàn) - chưa chắc đã xong`);
    } else if (stoppedBecause === "npc") {
      notes.push("mất kết nối với NPC giữa chừng - chưa chắc đã xong");
    }

    const perDungeon = new Map<string, number>();
    for (const name of tickets) perDungeon.set(name, (perDungeon.get(name) ?? 0) + 1);
    for (const name of reachableSelection) {
      const got = [...perDungeon.entries()].find(([key]) => sameDungeon(key, name))?.[1] ?? 0;
      if (got > 0) continue;
      const stillOffered = remaining.some(
        (quest) => quest.available && sameDungeon(name, quest.dungeonName),
      );
      notes.push(
        stillOffered
          ? `${name}: KHÔNG nhận được vé nào dù NPC vẫn còn quest - cần xem lại`
          : `${name}: không còn quest ở NPC (đã đủ hôm nay)`,
      );
    }
    return { tickets, notes };
  }

  /** Brings the NPC dialog back, since each quest press closes it. */
  async #reopenNpc(context: TaskContext, routeName: string): Promise<boolean> {
    if (await context.session.isVisible(".mc-win.npc-win")) return true;
    if (!(await openDungeonBoard(context.session))) return false;
    return await travelToDungeonNpc(context.session, routeName, 30_000);
  }
}

const notReady = (reason: string): TaskProbe => ({
  ready: false,
  reason,
  usedToday: null,
  limitToday: null,
  cooldownMs: null,
});

const summarise = (panel: AutoDungeonPanel): Record<string, string> => ({
  running: panel.cards.filter((card) => card.running).map((card) => card.name).join(", ") || "(không có)",
  freeRuns: panel.freeRuns ?? "?",
  books: String(panel.books ?? "?"),
});

import type { AutomationTask, TaskContext, TaskProbe, TaskResult } from "@gamepilot/core";
import type { MagicCampusAdapter } from "./adapter";
import {
  closeCropShop,
  closeManor,
  harvestPlot,
  openManor,
  plantCrop,
  readManor,
  type ManorState,
} from "./manor";

export interface ManorTaskOptions {
  readonly adapter: MagicCampusAdapter;
}

export interface ManorSelection {
  /** Crop names the operator ticked. Empty means "do nothing". */
  readonly crops: readonly string[];
  /** Most plots to plant per sweep. Null means "every free plot". */
  readonly maxPlots: number | null;
}

export const readManorSelection = (options: Readonly<Record<string, unknown>>): ManorSelection => {
  const raw = options["crops"];
  const crops = Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    : [];
  const limit = options["maxPlots"];
  return {
    crops,
    maxPlots: typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : null,
  };
};

/**
 * Daily manor: harvest what is ripe, then replant.
 *
 * Harvesting is immediate - a crop can be taken the moment it is planted -
 * but the plot then sits on a 60 minute replant timer, so the cycle is paced
 * by the soil rather than by growth. Running every 90 minutes leaves margin
 * for a sweep that is late or interrupted.
 *
 * There is no daily cap: the game limits this with the timer, not a counter.
 * The `dailyLimit` below is only the scheduler's safety net against a runaway.
 */
export class ManorTask implements AutomationTask {
  public readonly id = "manor";
  public readonly displayName = "Trang viên";
  public readonly minIntervalMs = 90 * 60 * 1000;
  /** No real cap - 48 sweeps is far more than 24h of 90-minute runs needs. */
  public readonly dailyLimit = 48;
  public readonly configurable = true;
  public readonly optionsSchema = {
    choicesKey: "crops",
    limit: { key: "maxPlots", label: "Số ô tối đa mỗi lượt", max: 24 },
  } as const;

  readonly #adapter: MagicCampusAdapter;

  public constructor(options: ManorTaskOptions) {
    this.#adapter = options.adapter;
  }

  public async probe(context: TaskContext): Promise<TaskProbe> {
    const selection = readManorSelection(context.options);
    if (selection.crops.length === 0) {
      return notReady("chưa chọn cây - bấm ⚙ để chọn");
    }
    if (!(await this.#adapter.ensureWorld(context.session))) return notReady("chưa vào được thế giới");

    const state = await this.#open(context);
    if (state === null) return notReady("không mở được Trang Viên");

    const ripe = state.plots.filter((plot) => plot.state === "ripe");
    const empty = state.plots.filter((plot) => plot.state === "empty");
    const cooling = state.plots.filter((plot) => plot.state === "cooling");
    await closeManor(context.session);

    if (ripe.length > 0 || empty.length > 0) {
      const what: string[] = [];
      if (ripe.length > 0) what.push(`${String(ripe.length)} ô chín`);
      if (empty.length > 0) what.push(`${String(empty.length)} ô trống`);
      return { ready: true, reason: what.join(", "), usedToday: null, limitToday: null, cooldownMs: 0 };
    }

    // Everything is on the replant timer, so the soonest one sets the wait.
    const soonest = cooling
      .map((plot) => plot.readyAt)
      .filter((at): at is number => at !== null)
      .sort((a, b) => a - b)[0];
    const waitMs = soonest === undefined ? this.minIntervalMs : Math.max(0, soonest - Date.now());

    return {
      ready: false,
      reason:
        cooling.length > 0
          ? `${String(cooling.length)} ô đang chờ trồng lại`
          : "không có ô nào trồng hoặc thu được",
      usedToday: null,
      limitToday: null,
      cooldownMs: waitMs,
    };
  }

  public async run(context: TaskContext): Promise<TaskResult> {
    const startedAt = new Date().toISOString();
    const started = Date.now();
    const selection = readManorSelection(context.options);

    const finish = (
      outcome: TaskResult["outcome"],
      detail: string,
      before: ManorState | null,
      after: ManorState | null,
      cooldownMs: number | null = this.minIntervalMs,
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

    if (selection.crops.length === 0) return finish("skipped", "chưa chọn cây", null, null);
    if (!(await this.#adapter.ensureWorld(context.session))) {
      return finish("blocked", "chưa vào được thế giới", null, null);
    }

    const before = await this.#open(context);
    if (before === null) return finish("blocked", "không mở được Trang Viên", null, null);

    const notes: string[] = [];

    // Stamina only pays for stealing from other players, which this task does
    // not do - but if the game ever charges for own-plot work, stop rather
    // than hammer a button that cannot succeed.
    if (before.stamina !== null && before.stamina.current <= 0) {
      await closeManor(context.session);
      return finish("skipped", "hết lực hành động - chờ lượt sau", before, null);
    }

    // Clear anything already ripe: a ripe plot cannot be planted into.
    const harvested = [...(await this.#harvestRipe(context, before, notes))];

    const planted = await this.#plant(context, selection, notes);

    // A crop ripens the moment it is planted, so take it in this same pass -
    // that is what starts the plot's 60 minute replant timer. Leaving it in
    // the ground would just park the harvest until the next sweep.
    if (planted.length > 0) {
      harvested.push(...(await this.#harvestRipe(context, await readManor(context.session), notes)));
    }
    if (harvested.length > 0) notes.push(`thu hoạch ô ${harvested.join(", ")}`);

    const after = await readManor(context.session);
    await closeManor(context.session);

    const acted = harvested.length > 0 || planted.length > 0;
    const headline = acted
      ? [
          harvested.length > 0 ? `thu ${String(harvested.length)} ô` : null,
          planted.length > 0 ? `trồng ${String(planted.length)} ô` : null,
        ]
          .filter((part): part is string => part !== null)
          .join(", ")
      : "không có ô nào trồng hoặc thu được";

    return finish(
      acted ? "performed" : "skipped",
      [headline, ...notes].join("; "),
      before,
      after,
      nextWait(after, this.minIntervalMs),
    );
  }

  /** Harvests every ripe plot in the given state, returning the slots taken. */
  async #harvestRipe(
    context: TaskContext,
    state: ManorState,
    notes: string[],
  ): Promise<readonly number[]> {
    const taken: number[] = [];
    for (const plot of state.plots.filter((entry) => entry.state === "ripe")) {
      if (await harvestPlot(context.session, plot.slot)) taken.push(plot.slot);
      else notes.push(`không thu được ô ${String(plot.slot)}`);
    }
    return taken;
  }

  /**
   * Plants into free plots, cycling through the chosen crops.
   *
   * The plot is the game's pick, not ours - planting mode targets the next
   * free one - so this re-reads between plantings rather than assuming an
   * order.
   */
  async #plant(
    context: TaskContext,
    selection: ManorSelection,
    notes: string[],
  ): Promise<readonly number[]> {
    const planted: number[] = [];
    const free = (state: ManorState): number => state.plots.filter((plot) => plot.state === "empty").length;

    let state = await readManor(context.session);
    let budget = selection.maxPlots ?? free(state);
    if (selection.maxPlots !== null && free(state) > selection.maxPlots) {
      notes.push(`giới hạn ${String(selection.maxPlots)} ô/lượt`);
    }

    for (let attempt = 0; attempt < budget && free(state) > 0; attempt += 1) {
      // Round-robin, so ticking several crops spreads them across the plots.
      const crop = selection.crops[planted.length % selection.crops.length];
      if (crop === undefined) break;

      const outcome = await plantCrop(context.session, crop);
      if (!outcome.planted) {
        notes.push(outcome.reason);
        break;
      }
      planted.push(outcome.slot ?? 0);
      state = await readManor(context.session);
    }

    await closeCropShop(context.session);
    if (planted.length > 0) notes.push(`trồng ${selection.crops.join(", ")}`);
    return planted;
  }

  async #open(context: TaskContext): Promise<ManorState | null> {
    await this.#adapter.dismissModals(context.session, { keep: ".es-win" });
    if (!(await openManor(context.session))) return null;
    return await readManor(context.session);
  }
}

const notReady = (reason: string): TaskProbe => ({
  ready: false,
  reason,
  usedToday: null,
  limitToday: null,
  cooldownMs: null,
});

/**
 * How long until another sweep is worth running.
 *
 * Never shorter than the task's own interval: a plot clears its replant timer
 * after 60 minutes, but the runner will not call again for 90, so reporting
 * the plot's timer would promise a pass that cannot happen.
 */
const nextWait = (state: ManorState, intervalMs: number): number => {
  const soonest = state.plots
    .map((plot) => plot.readyAt)
    .filter((at): at is number => at !== null)
    .sort((a, b) => a - b)[0];
  if (soonest === undefined) return intervalMs;
  return Math.max(intervalMs, soonest - Date.now());
};

const summarise = (state: ManorState): Record<string, string> => {
  const count = (want: string): number => state.plots.filter((plot) => plot.state === want).length;
  return {
    plots: `${String(count("empty"))} trống / ${String(count("ripe"))} chín / ${String(count("cooling"))} chờ / ${String(count("locked"))} khoá`,
    stamina: state.stamina === null ? "?" : `${String(state.stamina.current)}/${String(state.stamina.max)}`,
    level: String(state.manorLevel ?? "?"),
  };
};

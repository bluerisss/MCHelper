import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TaskOutcome, TaskState, TaskStateStore } from "@gamepilot/core";

/** Local calendar day, which is what game dailies reset on. */
export const localDay = (date = new Date()): string => {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

interface StateFile {
  readonly entries: Record<string, TaskState>;
}

const key = (accountId: string, taskId: string): string => `${accountId}::${taskId}`;

const emptyState = (accountId: string, taskId: string, day: string): TaskState => ({
  taskId,
  accountId,
  day,
  runsToday: 0,
  lastRunAt: null,
  lastPerformedAt: null,
  lastOutcome: null,
  exhausted: false,
  counters: {},
});

/**
 * Per-account task counters persisted to a JSON file.
 *
 * Deliberately a file, not a database: the whole state is a handful of
 * counters, and an operator can read or reset it with a text editor. Counters
 * are stamped with the local day and reset themselves when the day rolls over,
 * so a long-running session does not keep yesterday's quota.
 *
 * This is a *safety net*, not the source of truth. Where the game reports its
 * own allowance, that wins - this only guards the cases where it does not, and
 * stops a restart loop from spending a whole day's quota in a minute.
 */
export class FileTaskStateStore implements TaskStateStore {
  readonly #path: string;
  #entries = new Map<string, TaskState>();
  #loaded = false;
  /** Serialises writes so concurrent accounts cannot clobber the file. */
  #writeChain: Promise<void> = Promise.resolve();

  public constructor(path: string) {
    this.#path = path;
  }

  public async load(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.#path, "utf8")) as StateFile;
      for (const [entryKey, value] of Object.entries(parsed.entries ?? {})) {
        this.#entries.set(entryKey, value);
      }
    } catch {
      // No file yet, or it is unreadable: start from zero rather than fail a run.
    }
  }

  public get(accountId: string, taskId: string): TaskState {
    const today = localDay();
    const existing = this.#entries.get(key(accountId, taskId));
    if (existing === undefined || existing.day !== today) return emptyState(accountId, taskId, today);
    // Tolerate state written before these fields existed.
    return {
      ...existing,
      counters: existing.counters ?? {},
      exhausted: existing.exhausted ?? false,
    };
  }

  public async setExhausted(accountId: string, taskId: string, exhausted: boolean): Promise<TaskState> {
    const next: TaskState = { ...this.get(accountId, taskId), exhausted };
    this.#entries.set(key(accountId, taskId), next);
    await this.#flush();
    return next;
  }

  /** Increments a named sub-counter, creating it at zero first. */
  public async bump(accountId: string, taskId: string, counter: string, by = 1): Promise<TaskState> {
    const current = this.get(accountId, taskId);
    const next: TaskState = {
      ...current,
      counters: { ...current.counters, [counter]: (current.counters[counter] ?? 0) + by },
    };
    this.#entries.set(key(accountId, taskId), next);
    await this.#flush();
    return next;
  }

  public async record(accountId: string, taskId: string, outcome: TaskOutcome): Promise<TaskState> {
    const current = this.get(accountId, taskId);
    const now = new Date().toISOString();
    const next: TaskState = {
      ...current,
      // Only a real action consumes quota - or starts the pacing clock. A
      // blocked or failed attempt changed nothing in the game, so making it
      // impose a ten-minute wait would just lose the day's allowance.
      runsToday: outcome === "performed" ? current.runsToday + 1 : current.runsToday,
      lastRunAt: now,
      lastPerformedAt: outcome === "performed" ? now : current.lastPerformedAt,
      lastOutcome: outcome,
      exhausted: current.exhausted,
      counters: current.counters,
    };
    this.#entries.set(key(accountId, taskId), next);
    await this.#flush();
    return next;
  }

  public all(): readonly TaskState[] {
    return [...this.#entries.values()];
  }

  #flush(): Promise<void> {
    this.#writeChain = this.#writeChain.then(async () => {
      const data: StateFile = { entries: Object.fromEntries(this.#entries) };
      await mkdir(dirname(this.#path), { recursive: true });
      await writeFile(this.#path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    });
    return this.#writeChain;
  }
}

export const defaultStatePath = (root: string): string => join(root, "tasks.json");

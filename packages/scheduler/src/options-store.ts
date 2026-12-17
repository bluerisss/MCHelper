import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { TaskOptionsStore } from "@gamepilot/core";

interface OptionsFile {
  readonly entries: Record<string, Record<string, unknown>>;
}

const key = (accountId: string, taskId: string): string => `${accountId}::${taskId}`;

/**
 * Per-account task settings persisted to JSON.
 *
 * Separate from `FileTaskStateStore` because the two have different
 * lifetimes: counters reset daily and are written constantly, settings are
 * written when the operator changes something and must never be reset.
 */
export class FileTaskOptionsStore implements TaskOptionsStore {
  readonly #path: string;
  #entries = new Map<string, Record<string, unknown>>();
  #loaded = false;
  #writeChain: Promise<void> = Promise.resolve();

  public constructor(path: string) {
    this.#path = path;
  }

  public async load(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.#path, "utf8")) as OptionsFile;
      for (const [entryKey, value] of Object.entries(parsed.entries ?? {})) {
        this.#entries.set(entryKey, value);
      }
    } catch {
      // No file yet, or unreadable: defaults are the right answer either way.
    }
  }

  public get(accountId: string, taskId: string): Readonly<Record<string, unknown>> {
    return this.#entries.get(key(accountId, taskId)) ?? {};
  }

  public async set(accountId: string, taskId: string, options: Record<string, unknown>): Promise<void> {
    this.#entries.set(key(accountId, taskId), options);
    await this.#flush();
  }

  #flush(): Promise<void> {
    this.#writeChain = this.#writeChain.then(async () => {
      const data: OptionsFile = { entries: Object.fromEntries(this.#entries) };
      await mkdir(dirname(this.#path), { recursive: true });
      await writeFile(this.#path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    });
    return this.#writeChain;
  }
}

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright";
import {
  createLogger,
  type BrowserRuntime,
  type BrowserRuntimeOptions,
  type BrowserSession,
  type Logger,
  type SessionOptions,
} from "@gamepilot/core";
import { canvasInstrumentationScript, TOOLCHAIN_SHIM_SOURCE } from "./instrumentation";
import { PlaywrightSession } from "./playwright-session";

export const DEFAULT_RUNTIME_OPTIONS: BrowserRuntimeOptions = {
  headless: true,
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
  timeoutMs: 45_000,
  slowMoMs: 0,
  artifactsDir: "artifacts",
  instrumentCanvas: true,
};

export class BrowserRuntimeError extends Error {
  public override readonly name = "BrowserRuntimeError";
}

/**
 * Chromium runtime. Knows nothing about any specific game - it only launches a
 * browser, hands out isolated contexts, and collects diagnostics.
 */
export class PlaywrightBrowserRuntime implements BrowserRuntime {
  public readonly options: BrowserRuntimeOptions;

  readonly #logger: Logger;
  readonly #sessions = new Set<PlaywrightSession>();
  #browser: Browser | null = null;

  public constructor(options: Partial<BrowserRuntimeOptions> = {}, logger: Logger = createLogger("browser-runtime")) {
    this.options = { ...DEFAULT_RUNTIME_OPTIONS, ...options };
    this.#logger = logger;
  }

  public get isLaunched(): boolean {
    return this.#browser !== null && this.#browser.isConnected();
  }

  public async launch(): Promise<void> {
    if (this.isLaunched) return;
    this.#logger.info(`Launching Chromium (headless=${String(this.options.headless)})`);
    this.#browser = await chromium.launch({
      headless: this.options.headless,
      slowMo: this.options.slowMoMs,
      args: ["--disable-dev-shm-usage"],
    });
    this.#browser.on("disconnected", () => {
      this.#logger.warn("Chromium disconnected");
    });
  }

  public async createSession(options: SessionOptions = {}): Promise<BrowserSession> {
    const browser = this.#browser;
    if (browser === null || !browser.isConnected()) {
      throw new BrowserRuntimeError("Runtime is not launched. Call launch() before createSession().");
    }

    const storageStatePath = this.#storageStatePathFor(options.storageKey);
    const restoreFrom =
      storageStatePath !== null && existsSync(storageStatePath) ? storageStatePath : undefined;
    if (restoreFrom !== undefined) {
      this.#logger.info(`Restoring saved session state for "${options.storageKey ?? ""}"`);
    }

    const context: BrowserContext = await browser.newContext({
      viewport: options.viewport ?? this.options.viewport,
      deviceScaleFactor: options.deviceScaleFactor ?? this.options.deviceScaleFactor,
      locale: options.locale ?? "vi-VN",
      ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
      ...(restoreFrom !== undefined ? { storageState: restoreFrom } : {}),
    });
    context.setDefaultTimeout(this.options.timeoutMs);

    // Must come first: every later init script and `evaluate` call depends on it.
    await context.addInitScript({ content: TOOLCHAIN_SHIM_SOURCE });

    if (this.options.instrumentCanvas) {
      await context.addInitScript(canvasInstrumentationScript);
    }

    const page = await context.newPage();
    const session = new PlaywrightSession({
      id: randomUUID(),
      browser,
      context,
      page,
      artifactsDir: this.options.artifactsDir,
      timeoutMs: this.options.timeoutMs,
      ...(storageStatePath !== null ? { storageStatePath } : {}),
    });
    this.#sessions.add(session);
    context.on("close", () => this.#sessions.delete(session));
    this.#logger.info(`Session ${session.id} created`);
    return session;
  }

  /**
   * Resolves where a session's cookies are persisted. Returns null when the
   * caller gave no key or the runtime has no storage directory configured, in
   * which case the context is throwaway.
   */
  #storageStatePathFor(storageKey: string | undefined): string | null {
    const dir = this.options.storageStateDir;
    if (storageKey === undefined || storageKey === "" || dir === undefined) return null;
    // Keys become file names, so refuse anything that could escape the directory.
    if (!/^[a-zA-Z0-9._-]+$/.test(storageKey)) {
      throw new BrowserRuntimeError(
        `Storage key "${storageKey}" may only contain letters, digits, dot, dash and underscore.`,
      );
    }
    return resolve(join(dir, `${storageKey}.json`));
  }

  /**
   * Graceful shutdown: close every session, then the browser. Errors from
   * individual closes are logged, never thrown, so one stuck context cannot
   * leak a whole Chromium process.
   */
  public async close(): Promise<void> {
    const results = await Promise.allSettled([...this.#sessions].map((session) => session.close()));
    for (const result of results) {
      if (result.status === "rejected") this.#logger.warn(`Session close failed: ${String(result.reason)}`);
    }
    this.#sessions.clear();

    if (this.#browser !== null) {
      try {
        await this.#browser.close();
      } catch (error) {
        this.#logger.warn(`Browser close failed: ${String(error)}`);
      }
      this.#browser = null;
      this.#logger.info("Chromium closed");
    }
  }
}

/** Launches a runtime, runs `fn`, and always shuts the browser down. */
export const withRuntime = async <T>(
  options: Partial<BrowserRuntimeOptions>,
  fn: (runtime: PlaywrightBrowserRuntime) => Promise<T>,
): Promise<T> => {
  const runtime = new PlaywrightBrowserRuntime(options);
  await runtime.launch();
  try {
    return await fn(runtime);
  } finally {
    await runtime.close();
  }
};

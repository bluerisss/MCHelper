import { chmod, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Browser, BrowserContext, ConsoleMessage, Page, Request, Response } from "playwright";
import {
  ensureArtifactDirs,
  redactUrl,
  sanitizeText,
  screenshotFileName,
  type BoundingRect,
  type BrowserSession,
  type ClickOptions,
  type ConsoleLevel,
  type ConsoleRecord,
  type DiagnosticsSnapshot,
  type ElementState,
  type FailedRequestRecord,
  type NavigationResult,
  type PageErrorRecord,
  type Point,
  type ScreenshotKind,
  type ScreenshotRequest,
  type ScreenshotResult,
  type ViewportInfo,
  type WaitUntil,
} from "@gamepilot/core";

const CONSOLE_LEVELS: ReadonlySet<string> = new Set(["log", "info", "debug", "warning", "error"]);
const toConsoleLevel = (type: string): ConsoleLevel =>
  CONSOLE_LEVELS.has(type) ? (type as ConsoleLevel) : "other";

/** Caps growth of in-memory diagnostics during long sessions. */
const MAX_RECORDS = 500;

export interface SessionDependencies {
  readonly id: string;
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly artifactsDir: string;
  readonly timeoutMs: number;
  /** Absolute path to persist storage state to, when the caller asked for it. */
  readonly storageStatePath?: string;
}

export class PlaywrightSession implements BrowserSession {
  public readonly id: string;

  readonly #context: BrowserContext;
  readonly #page: Page;
  readonly #artifactsDir: string;
  readonly #timeoutMs: number;
  readonly #storageStatePath: string | null;

  #console: ConsoleRecord[] = [];
  #pageErrors: PageErrorRecord[] = [];
  #failedRequests: FailedRequestRecord[] = [];
  #closed = false;

  public constructor(deps: SessionDependencies) {
    this.id = deps.id;
    this.#context = deps.context;
    this.#page = deps.page;
    this.#artifactsDir = deps.artifactsDir;
    this.#timeoutMs = deps.timeoutMs;
    this.#storageStatePath = deps.storageStatePath ?? null;
    this.#page.setDefaultTimeout(deps.timeoutMs);
    this.#page.setDefaultNavigationTimeout(deps.timeoutMs);
    this.#attachCollectors();
  }

  #push<T>(bucket: T[], record: T): void {
    if (bucket.length >= MAX_RECORDS) bucket.shift();
    bucket.push(record);
  }

  #attachCollectors(): void {
    this.#page.on("console", (message: ConsoleMessage) => {
      const location = message.location();
      this.#push<ConsoleRecord>(this.#console, {
        level: toConsoleLevel(message.type()),
        text: sanitizeText(message.text(), 1000),
        at: new Date().toISOString(),
        ...(location.url !== ""
          ? { location: `${redactUrl(location.url)}:${location.lineNumber}:${location.columnNumber}` }
          : {}),
      });
    });

    this.#page.on("pageerror", (error: Error) => {
      const stackHead = error.stack?.split("\n").slice(0, 4).join("\n");
      this.#push<PageErrorRecord>(this.#pageErrors, {
        name: error.name,
        message: sanitizeText(error.message, 1000),
        at: new Date().toISOString(),
        ...(stackHead !== undefined ? { stackHead: sanitizeText(stackHead, 800) } : {}),
      });
    });

    this.#page.on("requestfailed", (request: Request) => {
      this.#push<FailedRequestRecord>(this.#failedRequests, {
        url: redactUrl(request.url()),
        method: request.method(),
        resourceType: request.resourceType(),
        failure: sanitizeText(request.failure()?.errorText ?? "unknown", 300),
        at: new Date().toISOString(),
      });
    });

    // HTTP error responses are observed passively - never retried or probed.
    this.#page.on("response", (response: Response) => {
      const status = response.status();
      if (status < 400) return;
      const request = response.request();
      this.#push<FailedRequestRecord>(this.#failedRequests, {
        url: redactUrl(response.url()),
        method: request.method(),
        resourceType: request.resourceType(),
        failure: `HTTP ${status} ${response.statusText()}`.trim(),
        status,
        at: new Date().toISOString(),
      });
    });
  }

  public async navigate(url: string, waitUntil: WaitUntil = "domcontentloaded"): Promise<NavigationResult> {
    const startedAt = Date.now();
    const response = await this.#page.goto(url, { waitUntil, timeout: this.#timeoutMs });
    const finalUrl = this.#page.url();
    return {
      requestedUrl: url,
      finalUrl,
      redirected: normalizeUrl(finalUrl) !== normalizeUrl(url),
      httpStatus: response?.status() ?? null,
      title: await this.#page.title(),
      durationMs: Date.now() - startedAt,
      waitUntil,
    };
  }

  public url(): string {
    return this.#page.url();
  }

  public title(): Promise<string> {
    return this.#page.title();
  }

  public viewport(): Promise<ViewportInfo> {
    return this.#page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
    }));
  }

  public evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  public evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  public async evaluate<R, A>(fn: (arg?: A) => R | Promise<R>, arg?: A): Promise<R> {
    return this.#page.evaluate(fn as (arg: unknown) => R | Promise<R>, arg);
  }

  public async screenshot(request: ScreenshotRequest): Promise<ScreenshotResult> {
    const kind: ScreenshotKind = request.kind ?? "viewport";
    const layout = await ensureArtifactDirs(this.#artifactsDir);
    const capturedAt = new Date().toISOString();
    const path = join(layout.screenshots, screenshotFileName(request.name));
    const viewport = await this.viewport();

    if (kind === "element") {
      if (request.selector === undefined) {
        throw new Error(`Screenshot "${request.name}" is kind "element" but no selector was given.`);
      }
      const locator = this.#page.locator(request.selector).first();
      await locator.waitFor({ state: "visible", timeout: this.#timeoutMs });
      await locator.screenshot({ path, timeout: this.#timeoutMs });
      const box = await locator.boundingBox();
      return {
        name: request.name,
        kind,
        path,
        byteSize: await fileSize(path),
        capturedAt,
        viewport,
        ...(box !== null ? { clip: box } : {}),
      };
    }

    await this.#page.screenshot({
      path,
      fullPage: kind === "full-page",
      timeout: this.#timeoutMs,
      ...(request.clip !== undefined ? { clip: request.clip } : {}),
    });
    return {
      name: request.name,
      kind,
      path,
      byteSize: await fileSize(path),
      capturedAt,
      viewport,
      ...(request.clip !== undefined ? { clip: request.clip } : {}),
    };
  }

  public async elementBounds(selector: string): Promise<BoundingRect | null> {
    const locator = this.#page.locator(selector).first();
    if ((await locator.count()) === 0) return null;
    return await locator.boundingBox();
  }

  public async count(selector: string): Promise<number> {
    return await this.#page.locator(selector).count();
  }

  public async isVisible(selector: string): Promise<boolean> {
    const locator = this.#page.locator(selector).first();
    if ((await locator.count()) === 0) return false;
    return await locator.isVisible();
  }

  public async innerText(selector: string): Promise<string | null> {
    const locator = this.#page.locator(selector).first();
    if ((await locator.count()) === 0) return null;
    return (await locator.innerText()).trim();
  }

  /** The value is passed straight to Playwright and never recorded anywhere. */
  public async fill(selector: string, value: string): Promise<void> {
    await this.#page.locator(selector).first().fill(value, { timeout: this.#timeoutMs });
  }

  public async clickSelector(selector: string, options: ClickOptions = {}): Promise<void> {
    await this.#page
      .locator(selector)
      .first()
      .click({ button: options.button ?? "left", timeout: this.#timeoutMs });
    if (options.settleMs !== undefined && options.settleMs > 0) await this.wait(options.settleMs);
  }

  public async waitForSelector(
    selector: string,
    state: ElementState = "visible",
    timeoutMs = this.#timeoutMs,
  ): Promise<boolean> {
    try {
      await this.#page.locator(selector).first().waitFor({ state, timeout: timeoutMs });
      return true;
    } catch {
      return false;
    }
  }

  public async click(point: Point, options: ClickOptions = {}): Promise<void> {
    await this.#page.mouse.click(point.x, point.y, { button: options.button ?? "left" });
    if (options.settleMs !== undefined && options.settleMs > 0) await this.wait(options.settleMs);
  }

  public async wait(ms: number): Promise<void> {
    await this.#page.waitForTimeout(ms);
  }

  public diagnostics(): DiagnosticsSnapshot {
    return {
      console: [...this.#console],
      pageErrors: [...this.#pageErrors],
      failedRequests: [...this.#failedRequests],
    };
  }

  public clearDiagnostics(): void {
    this.#console = [];
    this.#pageErrors = [];
    this.#failedRequests = [];
  }

  public async bringToFront(): Promise<void> {
    await this.#page.bringToFront();
  }

  public frameUrls(): string[] {
    return this.#page.frames().map((frame) => redactUrl(frame.url()));
  }

  /**
   * Writes cookies and localStorage to this session's storage-state file.
   *
   * The file contains the game's auth cookie, so it is written with owner-only
   * permissions and its directory must stay out of version control.
   */
  public async saveStorageState(): Promise<string | null> {
    if (this.#storageStatePath === null) return null;
    await mkdir(dirname(this.#storageStatePath), { recursive: true });
    await this.#context.storageState({ path: this.#storageStatePath });
    await chmod(this.#storageStatePath, 0o600);
    return this.#storageStatePath;
  }

  /** Idempotent. Closing an already-closed session is not an error. */
  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#context.close();
  }
}

const normalizeUrl = (value: string): string => {
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/$/, "");
    return `${parsed.origin}${path}${parsed.search}`;
  } catch {
    return value;
  }
};

const fileSize = async (path: string): Promise<number> => {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
};

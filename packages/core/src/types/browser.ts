import type { BoundingRect, Point, Size, ViewportInfo } from "./geometry";
import type { DiagnosticsSnapshot } from "./diagnostics";

export type WaitUntil = "load" | "domcontentloaded" | "networkidle" | "commit";

export interface BrowserRuntimeOptions {
  readonly headless: boolean;
  readonly viewport: Size;
  readonly deviceScaleFactor: number;
  readonly timeoutMs: number;
  readonly slowMoMs: number;
  /** Directory under which screenshots/metadata are written. */
  readonly artifactsDir: string;
  /**
   * Install a pass-through recorder on `HTMLCanvasElement.prototype.getContext`
   * so the rendering technology can be observed rather than guessed. The hook
   * only records the requested context type and always delegates to the original.
   */
  readonly instrumentCanvas: boolean;
  /**
   * Extra Chromium command-line arguments, appended to the defaults.
   * Used to trim resource use on a host running many sessions.
   */
  readonly extraArgs?: readonly string[];
  /**
   * Where per-account cookies/storage are persisted. A session only uses it
   * when it is created with a `storageKey`; otherwise the context is throwaway.
   */
  readonly storageStateDir?: string;
}

export interface SessionOptions {
  readonly viewport?: Size;
  readonly deviceScaleFactor?: number;
  readonly userAgent?: string;
  readonly locale?: string;
  /**
   * Key under which cookies/localStorage are persisted and restored, typically
   * the account id. Requires `BrowserRuntimeOptions.storageStateDir`.
   * Omit for a throwaway context.
   */
  readonly storageKey?: string;
}

export interface NavigationResult {
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly redirected: boolean;
  readonly httpStatus: number | null;
  readonly title: string;
  readonly durationMs: number;
  readonly waitUntil: WaitUntil;
}

export type ScreenshotKind = "viewport" | "full-page" | "element";

export interface ScreenshotRequest {
  /** Slug used in the file name; a timestamp is appended automatically. */
  readonly name: string;
  readonly kind?: ScreenshotKind;
  /** Required when `kind` is `"element"`. */
  readonly selector?: string;
  readonly clip?: BoundingRect;
}

export interface ScreenshotResult {
  readonly name: string;
  readonly kind: ScreenshotKind;
  /** Path relative to the process working directory. */
  readonly path: string;
  readonly byteSize: number;
  readonly capturedAt: string;
  readonly viewport: ViewportInfo;
  readonly clip?: BoundingRect;
}

export type ElementState = "attached" | "detached" | "visible" | "hidden";

export interface ClickOptions {
  /** Milliseconds to wait after the click before observing the result. */
  readonly settleMs?: number;
  readonly button?: "left" | "right" | "middle";
}

/**
 * A single isolated page under automation. Deliberately narrow: game adapters
 * depend on this, never on Playwright, so the runtime stays replaceable.
 */
export interface BrowserSession {
  readonly id: string;
  navigate(url: string, waitUntil?: WaitUntil): Promise<NavigationResult>;
  url(): string;
  title(): Promise<string>;
  viewport(): Promise<ViewportInfo>;
  /** Runs `fn` inside the page. `fn` must be self-contained - it is serialized. */
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  screenshot(request: ScreenshotRequest): Promise<ScreenshotResult>;
  elementBounds(selector: string): Promise<BoundingRect | null>;
  /** Number of elements matching `selector`. Zero when absent. */
  count(selector: string): Promise<number>;
  isVisible(selector: string): Promise<boolean>;
  /** Visible text of the first match, or `null` when the selector matches nothing. */
  innerText(selector: string): Promise<string | null>;
  /** Types into an input. The value is never logged - used for credentials. */
  fill(selector: string, value: string): Promise<void>;
  clickSelector(selector: string, options?: ClickOptions): Promise<void>;
  waitForSelector(selector: string, state?: ElementState, timeoutMs?: number): Promise<boolean>;
  click(point: Point, options?: ClickOptions): Promise<void>;
  wait(ms: number): Promise<void>;
  diagnostics(): DiagnosticsSnapshot;
  clearDiagnostics(): void;
  /** Frame URLs, main frame first. */
  frameUrls(): string[];
  /**
   * Raises this session's window/tab above the others.
   *
   * With one window per account, finding the right one by hand stops scaling
   * at about three accounts. No-op in headless mode.
   */
  bringToFront(): Promise<void>;
  /**
   * Persists cookies/storage for this session's `storageKey`, so the next run
   * can resume without signing in again. No-op when no key was given.
   * Returns the file written, or null.
   */
  saveStorageState(): Promise<string | null>;
  close(): Promise<void>;
}

export interface BrowserRuntime {
  readonly options: BrowserRuntimeOptions;
  readonly isLaunched: boolean;
  launch(): Promise<void>;
  /** Each session gets its own browser context - the basis for multi-account later. */
  createSession(options?: SessionOptions): Promise<BrowserSession>;
  /** Idempotent: safe to call when never launched or already closed. */
  close(): Promise<void>;
}

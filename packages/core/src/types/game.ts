import type { BrowserSession, ScreenshotResult } from "./browser";
import type { CanvasInfo, IframeInfo } from "./canvas";
import type { DiagnosticsSnapshot } from "./diagnostics";
import type { BoundingRect, ViewportInfo } from "./geometry";

export type RenderingTechnology = "canvas-2d" | "webgl" | "webgl2" | "webgpu" | "dom" | "mixed" | "unknown";

export interface GameMetadata {
  /** Stable machine identifier, e.g. `"magic-campus"`. */
  readonly id: string;
  readonly displayName: string;
  /** Entry URL. Comes from configuration, never hardcoded in shared code. */
  readonly url: string;
  readonly genre: string;
  /** What the adapter can do today. Phase 1 adapters only declare discovery. */
  readonly capabilities: readonly GameCapability[];
  readonly requiresAuthentication: boolean;
}

export type GameCapability = "discovery" | "canvas-inspection" | "dry-run-click" | "authenticated-session";

/** Phase indicator for the game's own loading lifecycle, as far as it is observable. */
export type LoadState = "loading" | "ready" | "error" | "blocked" | "unknown";

export interface GameObservation {
  readonly gameId: string;
  readonly observedAt: string;
  readonly url: string;
  readonly title: string;
  readonly viewport: ViewportInfo;
  readonly loadState: LoadState;
  readonly renderingTechnology: RenderingTechnology;
  readonly canvases: readonly CanvasInfo[];
  readonly iframes: readonly IframeInfo[];
  /** The area the adapter believes is the interactive game surface, if any. */
  readonly gameArea: BoundingRect | null;
  /** Visible overlays/modals that would intercept pointer events. */
  readonly overlays: readonly OverlayInfo[];
  readonly diagnostics: DiagnosticsSnapshot;
  readonly notes: readonly string[];
}

export interface OverlayInfo {
  readonly selector: string;
  readonly bounds: BoundingRect;
  readonly zIndex: number;
  readonly coversViewportFraction: number;
  readonly textSample: string;
}

export interface GameAdapter {
  readonly metadata: GameMetadata;
  /** Navigate to the game and wait for whatever "loaded" means for this game. */
  open(session: BrowserSession): Promise<GameObservation>;
  /** Re-observe the current page without navigating. */
  observe(session: BrowserSession): Promise<GameObservation>;
  /** Capture the adapter's standard screenshot set for the current state. */
  captureViews(session: BrowserSession, prefix: string): Promise<readonly ScreenshotResult[]>;
}

export interface DiscoveryEnvironment {
  readonly userAgent: string;
  readonly platform: string;
  readonly languages: readonly string[];
  readonly hardwareConcurrency: number;
  readonly webglVendor: string | null;
  readonly webglRenderer: string | null;
  readonly webgl2Supported: boolean;
  readonly webgpuAvailable: boolean;
  readonly offscreenCanvasAvailable: boolean;
}

export interface DiscoveryResult {
  readonly gamePilotPhase: 1;
  readonly url: string;
  readonly title: string;
  readonly viewport: ViewportInfo;
  readonly canvases: readonly CanvasInfo[];
  readonly iframeCount: number;
  readonly discoveredAt: string;
  readonly navigation: {
    readonly requestedUrl: string;
    readonly finalUrl: string;
    readonly redirected: boolean;
    readonly httpStatus: number | null;
    readonly durationMs: number;
  };
  readonly environment: DiscoveryEnvironment;
  readonly observations: readonly GameObservation[];
  readonly screenshots: readonly ScreenshotResult[];
  readonly authenticated: boolean;
}

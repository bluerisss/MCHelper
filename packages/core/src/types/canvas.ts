import type { BoundingRect } from "./geometry";

export type CanvasContextType = "2d" | "webgl" | "webgl2" | "webgpu" | "bitmaprenderer" | "unknown";

export interface CanvasInfo {
  /** Document order index among all `<canvas>` elements found in the same frame. */
  readonly index: number;
  /** Best-effort CSS selector for re-locating the element. */
  readonly selector: string;
  readonly id: string | null;
  readonly className: string | null;
  /** Backing-store width in device pixels (`canvas.width`). */
  readonly width: number;
  /** Backing-store height in device pixels (`canvas.height`). */
  readonly height: number;
  /** Rendered width in CSS pixels. */
  readonly cssWidth: number;
  /** Rendered height in CSS pixels. */
  readonly cssHeight: number;
  readonly bounds: BoundingRect;
  readonly contextType: CanvasContextType;
  /** How the context type was established - hooked call vs. probe vs. not determined. */
  readonly contextEvidence: "observed-getContext" | "probed" | "undetermined";
  readonly visible: boolean;
  /**
   * Backing-store pixels per CSS pixel. A value other than the page's
   * devicePixelRatio means click coordinates need explicit scaling.
   */
  readonly scaleX: number;
  readonly scaleY: number;
  /** True when `scaleX`/`scaleY` differ from each other or from devicePixelRatio. */
  readonly hasCoordinateScaling: boolean;
  /** Frame the canvas was found in: `"main"` or the iframe URL. */
  readonly frame: string;
}

export interface IframeInfo {
  readonly index: number;
  readonly src: string | null;
  readonly name: string | null;
  readonly bounds: BoundingRect;
  readonly sameOrigin: boolean;
}

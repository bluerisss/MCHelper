import type { BoundingRect, Point, Size } from "./types/geometry";
import type { CanvasInfo } from "./types/canvas";

export type CoordinateRejection =
  | "not-finite"
  | "not-integer-safe"
  | "outside-viewport"
  | "outside-target"
  | "target-not-visible"
  | "target-zero-area";

export type ValidationResult =
  | { readonly ok: true; readonly point: Point }
  | { readonly ok: false; readonly reason: CoordinateRejection; readonly message: string };

const fail = (reason: CoordinateRejection, message: string): ValidationResult => ({ ok: false, reason, message });

/**
 * Validates a click point against the live viewport.
 *
 * Deliberately strict: Phase 1 never clicks blind, and a coordinate that is
 * off-screen or NaN is a bug in the caller, not something to clamp silently.
 */
export const validateViewportPoint = (point: Point, viewport: Size): ValidationResult => {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return fail("not-finite", `Point (${point.x}, ${point.y}) is not finite.`);
  }
  if (!Number.isSafeInteger(Math.trunc(point.x)) || !Number.isSafeInteger(Math.trunc(point.y))) {
    return fail("not-integer-safe", `Point (${point.x}, ${point.y}) exceeds the safe integer range.`);
  }
  if (point.x < 0 || point.y < 0 || point.x > viewport.width || point.y > viewport.height) {
    return fail(
      "outside-viewport",
      `Point (${point.x}, ${point.y}) is outside the ${viewport.width}x${viewport.height} viewport.`,
    );
  }
  return { ok: true, point };
};

export const isPointInRect = (point: Point, rect: BoundingRect): boolean =>
  point.x >= rect.x && point.y >= rect.y && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;

/** Validates a point against both the viewport and a specific target rectangle. */
export const validateTargetPoint = (point: Point, viewport: Size, target: BoundingRect): ValidationResult => {
  const viewportCheck = validateViewportPoint(point, viewport);
  if (!viewportCheck.ok) return viewportCheck;
  if (target.width <= 0 || target.height <= 0) {
    return fail("target-zero-area", `Target rectangle has zero area (${target.width}x${target.height}).`);
  }
  if (!isPointInRect(point, target)) {
    return fail(
      "outside-target",
      `Point (${point.x}, ${point.y}) is outside the target rect ` +
        `(${target.x}, ${target.y}, ${target.width}x${target.height}).`,
    );
  }
  return { ok: true, point };
};

/**
 * Maps a viewport point into a canvas' backing-store pixel coordinates.
 *
 * This is where the classic "my clicks land in the wrong place" bug lives: the
 * canvas' `width`/`height` attributes and its CSS box can differ by any factor,
 * so a hit test against game-internal pixel coordinates must go through here.
 * Returns `null` when the point is not over the canvas.
 */
export const viewportToCanvasPixel = (point: Point, canvas: CanvasInfo): Point | null => {
  if (!isPointInRect(point, canvas.bounds)) return null;
  if (canvas.bounds.width <= 0 || canvas.bounds.height <= 0) return null;
  return {
    x: ((point.x - canvas.bounds.x) / canvas.bounds.width) * canvas.width,
    y: ((point.y - canvas.bounds.y) / canvas.bounds.height) * canvas.height,
  };
};

/** Inverse of `viewportToCanvasPixel`: canvas pixel -> viewport CSS pixel. */
export const canvasPixelToViewport = (pixel: Point, canvas: CanvasInfo): Point | null => {
  if (canvas.width <= 0 || canvas.height <= 0) return null;
  return {
    x: canvas.bounds.x + (pixel.x / canvas.width) * canvas.bounds.width,
    y: canvas.bounds.y + (pixel.y / canvas.height) * canvas.bounds.height,
  };
};

/** Relative (0..1) coordinates inside a rect -> absolute viewport point. */
export const relativeToAbsolute = (relative: Point, rect: BoundingRect): Point => ({
  x: rect.x + relative.x * rect.width,
  y: rect.y + relative.y * rect.height,
});

export const rectCenter = (rect: BoundingRect): Point => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
});

import { describe, expect, it } from "vitest";
import {
  canvasPixelToViewport,
  isPointInRect,
  rectCenter,
  relativeToAbsolute,
  validateTargetPoint,
  validateViewportPoint,
  viewportToCanvasPixel,
  type CanvasInfo,
} from "@gamepilot/core";

const viewport = { width: 1600, height: 900 };

const canvas: CanvasInfo = {
  index: 0,
  selector: "#stage",
  id: "stage",
  className: null,
  width: 800,
  height: 600,
  cssWidth: 400,
  cssHeight: 300,
  bounds: { x: 40, y: 30, width: 400, height: 300 },
  contextType: "2d",
  contextEvidence: "observed-getContext",
  visible: true,
  scaleX: 2,
  scaleY: 2,
  hasCoordinateScaling: true,
  frame: "main",
};

describe("validateViewportPoint", () => {
  it("accepts a point inside the viewport", () => {
    expect(validateViewportPoint({ x: 10, y: 10 }, viewport)).toEqual({ ok: true, point: { x: 10, y: 10 } });
  });

  it("accepts the exact boundary", () => {
    expect(validateViewportPoint({ x: 1600, y: 900 }, viewport).ok).toBe(true);
    expect(validateViewportPoint({ x: 0, y: 0 }, viewport).ok).toBe(true);
  });

  it.each([
    { x: -1, y: 10 },
    { x: 10, y: -1 },
    { x: 1601, y: 10 },
    { x: 10, y: 901 },
  ])("rejects out-of-bounds point %j", (point) => {
    const result = validateViewportPoint(point, viewport);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("outside-viewport");
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("rejects %s", (value) => {
    const result = validateViewportPoint({ x: value, y: 10 }, viewport);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("not-finite");
  });

  it("never clamps - an invalid point stays invalid", () => {
    const result = validateViewportPoint({ x: 5000, y: 5000 }, viewport);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("1600x900");
  });
});

describe("validateTargetPoint", () => {
  const target = { x: 100, y: 100, width: 200, height: 200 };

  it("accepts a point inside the target", () => {
    expect(validateTargetPoint({ x: 150, y: 150 }, viewport, target).ok).toBe(true);
  });

  it("rejects a point inside the viewport but outside the target", () => {
    const result = validateTargetPoint({ x: 500, y: 500 }, viewport, target);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("outside-target");
  });

  it("rejects a zero-area target", () => {
    const result = validateTargetPoint({ x: 100, y: 100 }, viewport, { x: 100, y: 100, width: 0, height: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("target-zero-area");
  });

  it("checks the viewport before the target", () => {
    const result = validateTargetPoint({ x: -5, y: -5 }, viewport, target);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("outside-viewport");
  });
});

describe("canvas coordinate mapping", () => {
  it("maps a viewport point into backing-store pixels", () => {
    expect(viewportToCanvasPixel({ x: 40, y: 30 }, canvas)).toEqual({ x: 0, y: 0 });
    expect(viewportToCanvasPixel({ x: 240, y: 180 }, canvas)).toEqual({ x: 400, y: 300 });
    expect(viewportToCanvasPixel({ x: 440, y: 330 }, canvas)).toEqual({ x: 800, y: 600 });
  });

  it("returns null for a point outside the canvas", () => {
    expect(viewportToCanvasPixel({ x: 0, y: 0 }, canvas)).toBeNull();
    expect(viewportToCanvasPixel({ x: 1000, y: 1000 }, canvas)).toBeNull();
  });

  it("round-trips through the inverse mapping", () => {
    const point = { x: 123, y: 99 };
    const pixel = viewportToCanvasPixel(point, canvas);
    expect(pixel).not.toBeNull();
    const back = canvasPixelToViewport(pixel!, canvas);
    expect(back?.x).toBeCloseTo(point.x, 6);
    expect(back?.y).toBeCloseTo(point.y, 6);
  });

  it("guards against a zero-sized backing store", () => {
    expect(canvasPixelToViewport({ x: 1, y: 1 }, { ...canvas, width: 0, height: 0 })).toBeNull();
  });
});

describe("rect helpers", () => {
  it("computes the centre", () => {
    expect(rectCenter({ x: 10, y: 20, width: 100, height: 50 })).toEqual({ x: 60, y: 45 });
  });

  it("converts relative to absolute coordinates", () => {
    expect(relativeToAbsolute({ x: 0.5, y: 0.25 }, { x: 0, y: 0, width: 800, height: 400 })).toEqual({
      x: 400,
      y: 100,
    });
  });

  it("includes rect edges", () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    expect(isPointInRect({ x: 0, y: 0 }, rect)).toBe(true);
    expect(isPointInRect({ x: 10, y: 10 }, rect)).toBe(true);
    expect(isPointInRect({ x: 11, y: 5 }, rect)).toBe(false);
  });
});

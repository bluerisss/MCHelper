import { describe, expect, it } from "vitest";
import { deriveRenderingTechnology, diffSignatures, type PageSignature } from "@gamepilot/browser-runtime";
import type { CanvasInfo } from "@gamepilot/core";

const canvas = (overrides: Partial<CanvasInfo>): CanvasInfo => ({
  index: 0,
  selector: "canvas",
  id: null,
  className: null,
  width: 100,
  height: 100,
  cssWidth: 100,
  cssHeight: 100,
  bounds: { x: 0, y: 0, width: 100, height: 100 },
  contextType: "2d",
  contextEvidence: "observed-getContext",
  visible: true,
  scaleX: 1,
  scaleY: 1,
  hasCoordinateScaling: false,
  frame: "main",
  ...overrides,
});

describe("deriveRenderingTechnology", () => {
  it("reports DOM when there is no canvas at all", () => {
    expect(deriveRenderingTechnology([])).toBe("dom");
  });

  it.each([
    ["2d", "canvas-2d"],
    ["webgl", "webgl"],
    ["webgl2", "webgl2"],
    ["webgpu", "webgpu"],
  ] as const)("maps context %s to %s", (contextType, expected) => {
    expect(deriveRenderingTechnology([canvas({ contextType })])).toBe(expected);
  });

  it("reports mixed when visible canvases disagree", () => {
    expect(deriveRenderingTechnology([canvas({ contextType: "2d" }), canvas({ contextType: "webgl2", index: 1 })])).toBe(
      "mixed",
    );
  });

  it("ignores hidden canvases", () => {
    const canvases = [canvas({ contextType: "webgl2" }), canvas({ index: 1, contextType: "2d", visible: false })];
    expect(deriveRenderingTechnology(canvases)).toBe("webgl2");
  });

  it("does not assume a technology when the context is unobservable", () => {
    expect(deriveRenderingTechnology([canvas({ contextType: "unknown" })])).toBe("unknown");
  });

  it("returns unknown when every canvas is hidden", () => {
    expect(deriveRenderingTechnology([canvas({ visible: false })])).toBe("unknown");
  });
});

describe("diffSignatures", () => {
  const base: PageSignature = {
    url: "https://example.test/",
    title: "Game",
    elementCount: 100,
    textLength: 500,
    textHash: "abc123",
    canvasCount: 1,
    visibleDialogCount: 0,
  };

  it("reports no change for identical signatures", () => {
    expect(diffSignatures(base, { ...base })).toEqual([]);
  });

  it.each([
    ["url", { url: "https://example.test/play" }],
    ["title", { title: "Other" }],
    ["elementCount", { elementCount: 120 }],
    ["canvasCount", { canvasCount: 2 }],
    ["visibleDialogCount", { visibleDialogCount: 1 }],
  ])("detects a change in %s", (field, overrides) => {
    const changes = diffSignatures(base, { ...base, ...overrides });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toContain(field);
  });

  it("tolerates tiny text jitter when the content is identical", () => {
    expect(diffSignatures(base, { ...base, textLength: 503 })).toEqual([]);
  });

  it("reports a large text length change", () => {
    expect(diffSignatures(base, { ...base, textLength: 900 })).toHaveLength(1);
  });

  it("catches a content change that keeps the same length", () => {
    const changes = diffSignatures(base, { ...base, textHash: "def456" });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toContain("textContent changed");
  });
});

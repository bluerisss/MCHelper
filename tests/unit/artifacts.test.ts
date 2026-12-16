import { describe, expect, it } from "vitest";
import { fileTimestamp, screenshotFileName, slugify } from "@gamepilot/core";

describe("fileTimestamp", () => {
  it("produces a filesystem-safe ISO stamp", () => {
    const stamp = fileTimestamp(new Date("2026-12-16T08:50:30.723Z"));
    expect(stamp).toBe("2026-12-16T08-50-30-723Z");
    expect(stamp).not.toMatch(/[:.]/);
  });
});

describe("slugify", () => {
  it.each([
    ["Game Viewport", "game-viewport"],
    ["canvas/0", "canvas-0"],
    ["  spaced  ", "spaced"],
    ["Tiếng Việt", "ti-ng-vi-t"],
  ])("slugifies %s", (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it("falls back for input with no usable characters", () => {
    expect(slugify("///")).toBe("unnamed");
  });
});

describe("screenshotFileName", () => {
  it("combines the slug and timestamp", () => {
    expect(screenshotFileName("Initial Page", "2026-12-16T08-50-30-723Z")).toBe(
      "initial-page__2026-12-16T08-50-30-723Z.png",
    );
  });

  it("produces distinct names for the same slug at different times", () => {
    expect(screenshotFileName("x", "a")).not.toBe(screenshotFileName("x", "b"));
  });
});

import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, parseDotEnv } from "@gamepilot/core";

const baseEnv = { GAMEPILOT_GAME_URL: "https://example.test/" } satisfies NodeJS.ProcessEnv;

describe("parseDotEnv", () => {
  it("parses pairs, skips comments and blanks, and strips quotes", () => {
    const parsed = parseDotEnv(
      ["# comment", "", "A=1", 'B="two words"', "C='three'", "D=has=equals", "  E = spaced  "].join("\n"),
    );
    expect(parsed).toEqual({ A: "1", B: "two words", C: "three", D: "has=equals", E: "spaced" });
  });

  it("ignores lines without a key", () => {
    expect(parseDotEnv("=novalue\njunk")).toEqual({});
  });
});

describe("loadConfig", () => {
  it("requires the game URL rather than defaulting to one", () => {
    expect(() => loadConfig({})).toThrowError(ConfigError);
  });

  it("rejects a non-absolute or non-http URL", () => {
    expect(() => loadConfig({ GAMEPILOT_GAME_URL: "mafapthuat.lol" })).toThrowError(ConfigError);
    expect(() => loadConfig({ GAMEPILOT_GAME_URL: "file:///etc/passwd" })).toThrowError(ConfigError);
  });

  it("applies documented defaults", () => {
    const config = loadConfig(baseEnv);
    expect(config.runtime.headless).toBe(true);
    expect(config.runtime.viewport).toEqual({ width: 1600, height: 900 });
    expect(config.runtime.instrumentCanvas).toBe(true);
    expect(config.credentials).toBeNull();
    expect(config.gameClientUrl).toBeNull();
  });

  it("parses booleans and numbers", () => {
    const config = loadConfig({
      ...baseEnv,
      GAMEPILOT_HEADLESS: "false",
      GAMEPILOT_VIEWPORT_WIDTH: "1280",
      GAMEPILOT_TIMEOUT_MS: "9000",
    });
    expect(config.runtime.headless).toBe(false);
    expect(config.runtime.viewport.width).toBe(1280);
    expect(config.runtime.timeoutMs).toBe(9000);
  });

  it("rejects malformed booleans and numbers", () => {
    expect(() => loadConfig({ ...baseEnv, GAMEPILOT_HEADLESS: "maybe" })).toThrowError(ConfigError);
    expect(() => loadConfig({ ...baseEnv, GAMEPILOT_TIMEOUT_MS: "soon" })).toThrowError(ConfigError);
  });

  it("requires username and password together", () => {
    expect(() => loadConfig({ ...baseEnv, GAMEPILOT_ACCOUNT_USERNAME: "only-user" })).toThrowError(ConfigError);
    expect(() => loadConfig({ ...baseEnv, GAMEPILOT_ACCOUNT_PASSWORD: "only-pass" })).toThrowError(ConfigError);
  });

  it("exposes credentials only when both are present", () => {
    const config = loadConfig({
      ...baseEnv,
      GAMEPILOT_ACCOUNT_USERNAME: "someone",
      GAMEPILOT_ACCOUNT_PASSWORD: "secret",
    });
    expect(config.credentials).toEqual({ username: "someone", password: "secret" });
  });

  it("keeps the client URL separate from the portal URL", () => {
    const config = loadConfig({ ...baseEnv, GAMEPILOT_GAME_CLIENT_URL: "https://play.example.test/" });
    expect(config.gameClientUrl).toBe("https://play.example.test/");
    expect(config.gameUrl).not.toBe(config.gameClientUrl);
  });
});

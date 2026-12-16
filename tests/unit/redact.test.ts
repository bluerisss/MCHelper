import { describe, expect, it } from "vitest";
import { redactSecrets, redactUrl, sanitizeText, truncate } from "@gamepilot/core";

describe("redactSecrets", () => {
  it.each([
    ["password=example-pass-value", "password"],
    ["Password: hunter2", "Password"],
    ['{"token":"abc123def456"}', "token"],
    ["api_key = sk-live-0123456789", "api_key"],
    ["sessionid=9f8e7d6c5b4a", "sessionid"],
    ["cookie: sid=deadbeefcafe", "cookie"],
  ])("redacts the value in %s", (input, key) => {
    const output = redactSecrets(input);
    expect(output).toContain("[REDACTED]");
    expect(output.toLowerCase()).toContain(key.toLowerCase());
  });

  it("redacts bearer tokens while keeping the scheme", () => {
    const output = redactSecrets("Authorization: Bearer abcdefghijklmnop");
    expect(output).not.toContain("abcdefghijklmnop");
    expect(output).toContain("[REDACTED]");
  });

  it("redacts JWTs anywhere in the text", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(redactSecrets(`got ${jwt} back`)).not.toContain(jwt);
  });

  it("leaves ordinary text untouched", () => {
    const text = "Canvas 0 is 1600x900 at (0, 0)";
    expect(redactSecrets(text)).toBe(text);
  });

  it("handles an empty string", () => {
    expect(redactSecrets("")).toBe("");
  });
});

describe("redactUrl", () => {
  it("redacts sensitive query parameters and keeps the rest", () => {
    const output = redactUrl("https://example.test/play?server=s1&token=supersecretvalue&lang=vi");
    expect(output).toContain("server=s1");
    expect(output).toContain("lang=vi");
    expect(output).not.toContain("supersecretvalue");
  });

  it("strips basic-auth credentials", () => {
    const output = redactUrl("https://user:pass@example.test/path");
    expect(output).not.toContain("pass@");
  });

  it("passes through a URL with nothing sensitive", () => {
    const url = "https://play.example.test/ui/index.json";
    expect(redactUrl(url)).toBe(url);
  });

  it("falls back to text redaction for a non-URL", () => {
    expect(redactUrl("not a url token=abcdefgh")).toContain("[REDACTED]");
  });
});

describe("truncate / sanitizeText", () => {
  it("leaves short input alone", () => {
    expect(truncate("short", 100)).toBe("short");
  });

  it("marks how much was cut", () => {
    expect(truncate("x".repeat(50), 10)).toBe(`${"x".repeat(10)}…[+40 chars]`);
  });

  it("redacts before truncating", () => {
    const output = sanitizeText(`password=${"s".repeat(400)}`, 60);
    expect(output).not.toContain("ssss");
    expect(output).toContain("[REDACTED]");
  });
});

/**
 * Secret scrubbing for anything that gets logged or written to artifacts.
 *
 * Phase 1 collects console output, URLs and error text from a live game. Any of
 * those can carry a session token or a password typed into a form, so every
 * free-text field is funnelled through here before it leaves the process.
 */

const SENSITIVE_KEYS = [
  "password",
  "passwd",
  "pwd",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "secret",
  "api_key",
  "apikey",
  "auth",
  "authorization",
  "session",
  "sessionid",
  "sid",
  "cookie",
  "jwt",
  "signature",
  "sign",
  "otp",
  "captcha",
];

const REDACTED = "[REDACTED]";

/** `key=value`, `key: value`, `"key":"value"` for any sensitive key. */
const keyValuePattern = new RegExp(
  `(["']?(?:${SENSITIVE_KEYS.join("|")})["']?\\s*[:=]\\s*["']?)([^"'&,;\\s}]{1,512})`,
  "gi",
);

/** Bearer tokens and bare JWTs. */
const bearerPattern = /\b(bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi;
const jwtPattern = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g;

export const redactSecrets = (input: string): string => {
  if (input.length === 0) return input;
  return input
    .replace(jwtPattern, REDACTED)
    .replace(bearerPattern, `$1${REDACTED}`)
    .replace(keyValuePattern, `$1${REDACTED}`);
};

/** Redacts sensitive query parameters while keeping the URL shape readable. */
export const redactUrl = (rawUrl: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return redactSecrets(rawUrl);
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_KEYS.includes(key.toLowerCase())) {
      parsed.searchParams.set(key, REDACTED);
    }
  }
  if (parsed.username !== "" || parsed.password !== "") {
    parsed.username = REDACTED;
    parsed.password = "";
  }
  if (parsed.hash.length > 1) {
    parsed.hash = `#${redactSecrets(parsed.hash.slice(1))}`;
  }
  return parsed.toString();
};

/** Truncates long strings so artifacts stay small and reviewable. */
export const truncate = (input: string, max = 2000): string =>
  input.length <= max ? input : `${input.slice(0, max)}…[+${input.length - max} chars]`;

/** Convenience: redact then truncate, the standard treatment for collected text. */
export const sanitizeText = (input: string, max = 2000): string => truncate(redactSecrets(input), max);

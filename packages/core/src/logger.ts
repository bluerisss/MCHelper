import { sanitizeText } from "./redact";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, ...rest: unknown[]): void;
  info(message: string, ...rest: unknown[]): void;
  warn(message: string, ...rest: unknown[]): void;
  error(message: string, ...rest: unknown[]): void;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Console logger that scrubs secrets from every message it emits. Using it
 * instead of raw `console.log` is what keeps tokens out of CI logs.
 */
export const createLogger = (scope: string, minLevel: LogLevel = "info"): Logger => {
  const emit = (level: LogLevel, message: string, rest: unknown[]): void => {
    if (ORDER[level] < ORDER[minLevel]) return;
    const line = `[${scope}] ${sanitizeText(message)}`;
    const extras = rest.map((value) =>
      typeof value === "string" ? sanitizeText(value) : sanitizeText(safeStringify(value)),
    );
    const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
    sink(line, ...extras);
  };

  return {
    debug: (message, ...rest) => emit("debug", message, rest),
    info: (message, ...rest) => emit("info", message, rest),
    warn: (message, ...rest) => emit("warn", message, rest),
    error: (message, ...rest) => emit("error", message, rest),
  };
};

const safeStringify = (value: unknown): string => {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

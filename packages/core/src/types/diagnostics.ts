/**
 * Observability records collected from a browser session.
 *
 * All free-text fields are expected to have passed through `redactSecrets`
 * before reaching these types, so they are safe to persist as artifacts.
 */

export type ConsoleLevel = "log" | "info" | "debug" | "warning" | "error" | "other";

export interface ConsoleRecord {
  readonly level: ConsoleLevel;
  readonly text: string;
  readonly at: string;
  readonly location?: string;
}

export interface PageErrorRecord {
  readonly name: string;
  readonly message: string;
  readonly at: string;
  /** First frames only, to keep artifacts small. */
  readonly stackHead?: string;
}

export interface FailedRequestRecord {
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  /** Network-level failure text, or the HTTP status for 4xx/5xx responses. */
  readonly failure: string;
  readonly status?: number;
  readonly at: string;
}

export interface DiagnosticsSnapshot {
  readonly console: readonly ConsoleRecord[];
  readonly pageErrors: readonly PageErrorRecord[];
  readonly failedRequests: readonly FailedRequestRecord[];
}

export const emptyDiagnostics = (): DiagnosticsSnapshot => ({
  console: [],
  pageErrors: [],
  failedRequests: [],
});

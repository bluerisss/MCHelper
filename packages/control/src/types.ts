import type { GameStatusSummary, LogLevel, TaskOutcome } from "@gamepilot/core";

export type AccountStatus = "offline" | "connecting" | "online" | "error";

export interface TaskView {
  readonly taskId: string;
  readonly displayName: string;
  readonly running: boolean;
  /** A stop was requested but the loop has not finished its pass yet. */
  readonly stopping: boolean;
  readonly runsToday: number;
  readonly dailyLimit: number;
  readonly minIntervalMs: number;
  readonly lastOutcome: TaskOutcome | null;
  readonly lastDetail: string | null;
  readonly lastRunAt: string | null;
  /** When the local gate would next allow a run; null means "now". */
  readonly nextEligibleAt: string | null;
}

export interface AccountView {
  readonly accountId: string;
  readonly label: string;
  readonly server: string | null;
  readonly enabled: boolean;
  readonly status: AccountStatus;
  readonly error: string | null;
  readonly onlineSince: string | null;
  /** True when the session was resumed from saved cookies. */
  readonly resumedSession: boolean;
  readonly game: GameStatusSummary | null;
  readonly tasks: readonly TaskView[];
}

export interface ControlState {
  readonly gameId: string;
  readonly headless: boolean;
  readonly updatedAt: string;
  readonly accounts: readonly AccountView[];
}

export interface LogEntry {
  readonly at: string;
  readonly level: LogLevel;
  /** Null for orchestrator-wide messages. */
  readonly accountId: string | null;
  readonly message: string;
}

export type ControlEvent =
  | { readonly type: "state"; readonly state: ControlState }
  | { readonly type: "log"; readonly entry: LogEntry };

export type ControlListener = (event: ControlEvent) => void;

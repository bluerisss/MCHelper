import type { GameStatusSummary, LogLevel, TaskOutcome } from "@gamepilot/core";

export type AccountStatus = "offline" | "connecting" | "online" | "error";

export interface TaskView {
  readonly taskId: string;
  readonly displayName: string;
  readonly running: boolean;
  /** True when this task takes per-account settings the operator can edit. */
  readonly configurable: boolean;
  /** How many choices are currently ticked, for an at-a-glance summary. */
  readonly selectedCount: number;
  /**
   * Which settings key holds the ticked choices, and an optional numeric
   * limit the operator can set alongside them. Declared by the task so the
   * panel can render both without knowing what either means.
   */
  readonly optionsSchema: TaskOptionsSchema | null;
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
  /**
   * True when the task has reported it is finished until tomorrow. The panel
   * tags it and disables its start button; it clears at midnight, or when
   * its settings change.
   */
  readonly exhausted: boolean;
}

export interface TaskOptionsSchema {
  /** Settings key the ticked choices are stored under, e.g. `"dungeons"`. */
  readonly choicesKey: string;
  /** An optional "at most N per run" control. */
  readonly limit?: {
    readonly key: string;
    readonly label: string;
    readonly max: number;
  };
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
  /** True when this account's session has a real window on screen. */
  readonly visible: boolean;
  /** True while the session is being moved between the two browsers. */
  readonly moving: boolean;
  readonly game: GameStatusSummary | null;
  readonly tasks: readonly TaskView[];
}

export interface ControlState {
  readonly gameId: string;
  /** False when the panel may never open a window (a display-less host). */
  readonly canReveal: boolean;
  /** False when the registry came from `.env` and cannot be edited here. */
  readonly registryWritable: boolean;
  readonly updatedAt: string;
  readonly accounts: readonly AccountView[];
}

export interface LogEntry {
  readonly at: string;
  readonly level: LogLevel;
  /** Null for orchestrator-wide messages. */
  readonly accountId: string | null;
  /** Null for messages that are not about one particular task. */
  readonly taskId: string | null;
  readonly message: string;
}

export type ControlEvent =
  | { readonly type: "state"; readonly state: ControlState }
  | { readonly type: "log"; readonly entry: LogEntry };

export type ControlListener = (event: ControlEvent) => void;

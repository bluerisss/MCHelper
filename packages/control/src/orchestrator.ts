import { AccountSessionManager, type ManagedAccountSession } from "@gamepilot/accounts";
import { PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import { FileTaskStateStore, TaskLoop, gate, resolveLimits, type TaskLimits } from "@gamepilot/scheduler";
import type {
  Account,
  AccountStore,
  AutomationTask,
  BrowserRuntimeOptions,
  GameAdapter,
  GameAuthenticator,
  GameSessionPreparer,
  GameStatusProvider,
  Logger,
  LogLevel,
  TaskContext,
  TaskResult,
} from "@gamepilot/core";
import type { AccountStatus, AccountView, ControlEvent, ControlListener, ControlState, LogEntry, TaskView } from "./types";

export interface OrchestratorOptions {
  readonly gameId: string;
  readonly store: AccountStore;
  readonly adapter: GameAdapter & GameAuthenticator & GameStatusProvider & GameSessionPreparer;
  readonly tasks: readonly AutomationTask[];
  readonly runtimeOptions: BrowserRuntimeOptions;
  readonly taskStatePath: string;
  readonly logger?: Logger;
  /** Entries kept in the ring buffer served to new UI clients. Default 200. */
  readonly logBufferSize?: number;
}

interface AccountRuntime {
  readonly account: Account;
  status: AccountStatus;
  error: string | null;
  onlineSince: string | null;
  resumedSession: boolean;
  session: ManagedAccountSession | null;
  game: AccountView["game"];
  /** Live task loops, keyed by task id. */
  readonly loops: Map<string, TaskLoop>;
  /** Tasks asked to stop whose loop has not yet unwound. */
  readonly stopping: Set<string>;
  readonly lastResults: Map<string, TaskResult>;
}

/**
 * Keeps browser sessions alive across requests and drives tasks per account.
 *
 * The CLI opens a browser, does one thing and exits. A control panel needs the
 * opposite: sessions that outlive any single request, so the operator can watch
 * and interact with the same window the automation is driving. This class owns
 * that lifetime.
 *
 * It stays game-agnostic by depending on the adapter interfaces rather than on
 * any particular game.
 */
export class Orchestrator {
  readonly #options: OrchestratorOptions;
  readonly #logger: Logger;
  readonly #accounts = new Map<string, AccountRuntime>();
  readonly #listeners = new Set<ControlListener>();
  readonly #logBuffer: LogEntry[] = [];
  readonly #taskState: FileTaskStateStore;

  #runtime: PlaywrightBrowserRuntime | null = null;
  #manager: AccountSessionManager | null = null;
  #starting: Promise<void> | null = null;

  public constructor(options: OrchestratorOptions) {
    this.#options = options;
    this.#logger = options.logger ?? consoleLogger();
    this.#taskState = new FileTaskStateStore(options.taskStatePath);

    for (const account of options.store.list()) {
      this.#accounts.set(account.id, {
        account,
        status: "offline",
        error: null,
        onlineSince: null,
        resumedSession: false,
        session: null,
        game: null,
        loops: new Map(),
        stopping: new Set(),
        lastResults: new Map(),
      });
    }
  }

  // --- subscription ----------------------------------------------------------

  public subscribe(listener: ControlListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Recent log lines, so a page that just connected is not blank. */
  public recentLogs(): readonly LogEntry[] {
    return [...this.#logBuffer];
  }

  // --- lifecycle -------------------------------------------------------------

  public async init(): Promise<void> {
    await this.#taskState.load();
  }

  /** Launches the browser on first use. Concurrent callers share one launch. */
  async #ensureRuntime(): Promise<AccountSessionManager> {
    if (this.#manager !== null && this.#runtime?.isLaunched === true) return this.#manager;
    this.#starting ??= (async () => {
      this.#log("info", null, `Launching Chromium (headless=${String(this.#options.runtimeOptions.headless)})`);
      const runtime = new PlaywrightBrowserRuntime(this.#options.runtimeOptions, this.#logger);
      await runtime.launch();
      this.#runtime = runtime;
      this.#manager = new AccountSessionManager({
        runtime,
        authenticator: this.#options.adapter,
        store: this.#options.store,
        logger: this.#logger,
        concurrency: 1,
      });
    })();

    try {
      await this.#starting;
    } finally {
      this.#starting = null;
    }
    if (this.#manager === null) throw new Error("Browser runtime failed to start.");
    return this.#manager;
  }

  /** Stops every loop, closes every session, shuts the browser down. */
  public async shutdown(): Promise<void> {
    for (const runtime of this.#accounts.values()) {
      for (const [taskId, loop] of runtime.loops) {
        loop.stop("shutting down");
        runtime.loops.delete(taskId);
        runtime.stopping.delete(taskId);
      }
    }
    await this.#manager?.closeAll();
    await this.#runtime?.close();
    this.#runtime = null;
    this.#manager = null;
    for (const runtime of this.#accounts.values()) {
      runtime.status = "offline";
      runtime.session = null;
      runtime.game = null;
      runtime.onlineSince = null;
    }
    this.#emitState();
  }

  // --- account actions -------------------------------------------------------

  /**
   * Signs an account in and leaves its window open.
   *
   * In headed mode this is literally the operator's window: the automation and
   * the human share it, which is the whole point of the control panel.
   */
  public async login(accountId: string): Promise<AccountView> {
    const runtime = this.#require(accountId);
    if (runtime.status === "online") return this.#view(runtime);
    if (runtime.status === "connecting") throw new ControlError(`"${accountId}" is already signing in.`);

    runtime.status = "connecting";
    runtime.error = null;
    this.#emitState();
    this.#log("info", accountId, "Signing in…");

    try {
      const manager = await this.#ensureRuntime();
      const entry = await manager.open(runtime.account);
      if (entry.state !== "ready") {
        runtime.status = "error";
        runtime.error = entry.error ?? "Sign-in failed.";
        this.#log("error", accountId, runtime.error);
        this.#emitState();
        return this.#view(runtime);
      }

      runtime.session = entry;
      runtime.resumedSession = entry.auth?.reusedSession ?? false;
      runtime.onlineSince = new Date().toISOString();
      runtime.status = "online";
      this.#log("info", accountId, runtime.resumedSession ? "Resumed a saved session." : "Signed in.");

      // Get as far as the world view, but never force past a screen the
      // operator may want to handle themselves (character select, for example).
      const inWorld = await this.#options.adapter.ensureReady(entry.session).catch(() => false);
      if (!inWorld) this.#log("warn", accountId, "Signed in but not in the world view - over to you.");
      await this.refresh(accountId);
      return this.#view(runtime);
    } catch (error) {
      runtime.status = "error";
      runtime.error = message(error);
      this.#log("error", accountId, runtime.error);
      this.#emitState();
      return this.#view(runtime);
    }
  }

  public async logout(accountId: string): Promise<AccountView> {
    const runtime = this.#require(accountId);
    for (const [taskId, loop] of runtime.loops) {
      loop.stop("account signed out");
      runtime.loops.delete(taskId);
      runtime.stopping.delete(taskId);
    }
    if (runtime.session !== null) await this.#manager?.close(accountId);
    runtime.session = null;
    runtime.status = "offline";
    runtime.game = null;
    runtime.onlineSince = null;
    runtime.error = null;
    this.#log("info", accountId, "Session closed.");
    this.#emitState();
    return this.#view(runtime);
  }

  /** Re-reads the game status for one account. */
  public async refresh(accountId: string): Promise<AccountView> {
    const runtime = this.#require(accountId);
    if (runtime.session === null || runtime.status !== "online") return this.#view(runtime);
    try {
      runtime.game = await this.#options.adapter.summarise(runtime.session.session);
    } catch (error) {
      this.#log("warn", accountId, `Could not read game status: ${message(error)}`);
      runtime.game = null;
    }
    this.#emitState();
    return this.#view(runtime);
  }

  // --- task actions ----------------------------------------------------------

  public startTask(accountId: string, taskId: string, overrides: Partial<TaskLimits> = {}): AccountView {
    const runtime = this.#require(accountId);
    if (runtime.status !== "online" || runtime.session === null) {
      throw new ControlError(`"${accountId}" is not signed in.`);
    }
    if (runtime.loops.has(taskId)) return this.#view(runtime);

    const task = this.#task(taskId);
    const limits = resolveLimits(task, overrides);
    const session = runtime.session.session;

    const loop = new TaskLoop({
      task,
      store: this.#taskState,
      limits,
      logger: this.#scopedLogger(accountId),
      maxSleepMs: 30_000,
      onPass: (results) => {
        for (const result of results) runtime.lastResults.set(result.taskId, result);
        void this.refresh(accountId).catch(() => undefined);
        this.#emitState();
      },
    });
    runtime.loops.set(taskId, loop);
    this.#log("info", accountId, `Task "${task.displayName}" started.`);
    this.#emitState();

    const context: TaskContext = {
      account: runtime.account,
      session,
      logger: this.#scopedLogger(accountId),
      dryRun: false,
    };

    // Fire and forget: the loop owns its own lifetime and reports through events.
    void loop
      .run([context])
      .catch((error: unknown) => {
        this.#log("error", accountId, `Task "${taskId}" crashed: ${message(error)}`);
      })
      .finally(() => {
        runtime.loops.delete(taskId);
        runtime.stopping.delete(taskId);
        this.#log("info", accountId, `Task "${taskId}" stopped.`);
        this.#emitState();
      });

    return this.#view(runtime);
  }

  public stopTask(accountId: string, taskId: string): AccountView {
    const runtime = this.#require(accountId);
    const loop = runtime.loops.get(taskId);
    if (loop === undefined) return this.#view(runtime);
    runtime.stopping.add(taskId);
    loop.stop("stopped from the control panel");
    this.#log("info", accountId, `Stopping task "${taskId}"…`);
    this.#emitState();
    return this.#view(runtime);
  }

  // --- state -----------------------------------------------------------------

  public state(): ControlState {
    return {
      gameId: this.#options.gameId,
      headless: this.#options.runtimeOptions.headless,
      updatedAt: new Date().toISOString(),
      accounts: [...this.#accounts.values()].map((runtime) => this.#view(runtime)),
    };
  }

  #view(runtime: AccountRuntime): AccountView {
    return {
      accountId: runtime.account.id,
      label: runtime.account.label,
      server: runtime.account.server,
      enabled: runtime.account.enabled,
      status: runtime.status,
      error: runtime.error,
      onlineSince: runtime.onlineSince,
      resumedSession: runtime.resumedSession,
      game: runtime.game,
      tasks: this.#options.tasks.map((task) => this.#taskView(runtime, task)),
    };
  }

  #taskView(runtime: AccountRuntime, task: AutomationTask): TaskView {
    const state = this.#taskState.get(runtime.account.id, task.id);
    const limits = resolveLimits(task);
    const decision = gate(state, limits);
    const result = runtime.lastResults.get(task.id) ?? null;

    return {
      taskId: task.id,
      displayName: task.displayName,
      running: runtime.loops.has(task.id),
      stopping: runtime.stopping.has(task.id),
      runsToday: state.runsToday,
      dailyLimit: limits.dailyLimit,
      minIntervalMs: limits.minIntervalMs,
      lastOutcome: state.lastOutcome,
      lastDetail: result?.detail ?? null,
      lastRunAt: state.lastRunAt,
      nextEligibleAt:
        decision.allowed || decision.retryInMs === null
          ? null
          : new Date(Date.now() + decision.retryInMs).toISOString(),
    };
  }

  // --- internals -------------------------------------------------------------

  #require(accountId: string): AccountRuntime {
    const runtime = this.#accounts.get(accountId);
    if (runtime === undefined) throw new ControlError(`Unknown account "${accountId}".`);
    return runtime;
  }

  #task(taskId: string): AutomationTask {
    const task = this.#options.tasks.find((candidate) => candidate.id === taskId);
    if (task === undefined) throw new ControlError(`Unknown task "${taskId}".`);
    return task;
  }

  #emitState(): void {
    this.#emit({ type: "state", state: this.state() });
  }

  #emit(event: ControlEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A broken subscriber must not take the orchestrator down.
      }
    }
  }

  #log(level: LogLevel, accountId: string | null, text: string): void {
    const entry: LogEntry = { at: new Date().toISOString(), level, accountId, message: text };
    this.#logBuffer.push(entry);
    const limit = this.#options.logBufferSize ?? 200;
    while (this.#logBuffer.length > limit) this.#logBuffer.shift();
    this.#emit({ type: "log", entry });
  }

  /** Mirrors a task's own logging into the UI stream. */
  #scopedLogger(accountId: string): Logger {
    const prefix = `[${accountId}] `;
    const forward = (level: LogLevel) => (text: string): void => {
      // Tasks prefix their own lines with the account id; the UI already shows
      // it in a column, so strip the duplicate rather than print it twice.
      this.#log(level, accountId, text.startsWith(prefix) ? text.slice(prefix.length) : text);
    };
    return {
      debug: forward("debug"),
      info: forward("info"),
      warn: forward("warn"),
      error: forward("error"),
    };
  }
}

export class ControlError extends Error {
  public override readonly name = "ControlError";
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const consoleLogger = (): Logger => ({
  debug: () => undefined,
  info: (text) => console.log(text),
  warn: (text) => console.warn(text),
  error: (text) => console.error(text),
});

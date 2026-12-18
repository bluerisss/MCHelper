import {
  AccountSessionManager,
  type FileAccountStore,
  type ManagedAccountSession,
  type NewAccountInput,
} from "@gamepilot/accounts";
import { HEADLESS_ONLY_ARGS, PlaywrightBrowserRuntime } from "@gamepilot/browser-runtime";
import {
  FileTaskOptionsStore,
  FileTaskStateStore,
  TaskLoop,
  gate,
  resolveLimits,
  type TaskLimits,
} from "@gamepilot/scheduler";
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
  Size,
  TaskChoice,
  TaskChoiceProvider,
  LogLevel,
  TaskContext,
  TaskResult,
} from "@gamepilot/core";
import type { AccountStatus, AccountView, ControlEvent, ControlListener, ControlState, LogEntry, TaskView } from "./types";

export interface OrchestratorOptions {
  readonly gameId: string;
  /** A `FileAccountStore` additionally allows adding and removing accounts. */
  readonly store: AccountStore | FileAccountStore;
  readonly adapter: GameAdapter &
    GameAuthenticator &
    GameStatusProvider &
    GameSessionPreparer &
    TaskChoiceProvider;
  readonly tasks: readonly AutomationTask[];
  /**
   * Browser options. `headless` here is ignored: the orchestrator runs a
   * headless browser for background work and launches a headed one on demand.
   */
  readonly runtimeOptions: BrowserRuntimeOptions;
  /**
   * When true the panel never opens a window, so sessions stay headless and
   * "reveal" is refused. For a host with no display.
   */
  readonly neverReveal?: boolean;
  /**
   * Render scale for background sessions. A visible window always renders at
   * full scale - it exists to be looked at - so this applies only to the
   * headless browser, where the pixels are never seen.
   */
  readonly backgroundScale?: number;
  /**
   * Size of a revealed window as a fraction of the configured viewport.
   * Fewer pixels to paint, at full rendering quality.
   */
  readonly revealScale?: number;
  /**
   * Shared task state. Injected rather than built from a path because a task
   * may need the same store - two instances pointed at one file would clobber
   * each other's writes.
   */
  readonly taskState: FileTaskStateStore;
  readonly taskOptions: FileTaskOptionsStore;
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
  /** Which browser this account's session currently lives in. */
  visible: boolean;
  moving: boolean;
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
  readonly #taskOptions: FileTaskOptionsStore;

  /** Keyed by visibility: `false` = the background browser, `true` = the window one. */
  readonly #runtimes = new Map<boolean, PlaywrightBrowserRuntime>();
  readonly #managers = new Map<boolean, AccountSessionManager>();
  readonly #starting = new Map<boolean, Promise<void>>();

  public constructor(options: OrchestratorOptions) {
    this.#options = options;
    this.#logger = options.logger ?? consoleLogger();
    this.#taskState = options.taskState;
    this.#taskOptions = options.taskOptions;

    for (const account of options.store.list()) this.#track(account);
  }

  #track(account: Account): AccountRuntime {
    const runtime: AccountRuntime = {
      account,
      status: "offline",
      error: null,
      onlineSince: null,
      resumedSession: false,
      visible: false,
      moving: false,
      session: null,
      game: null,
      loops: new Map(),
      stopping: new Set(),
      lastResults: new Map(),
    };
    this.#accounts.set(account.id, runtime);
    return runtime;
  }

  /** The store, when it is one that supports registry edits. */
  #writableStore(): FileAccountStore {
    const store = this.#options.store as Partial<FileAccountStore>;
    if (typeof store.add !== "function" || store.writable !== true) {
      throw new ControlError(
        "The account registry is not writable here. Create accounts.json (see accounts.example.json).",
      );
    }
    return store as FileAccountStore;
  }

  // --- registry --------------------------------------------------------------

  /** Adds an account to the registry and starts tracking it. */
  public async addAccount(input: NewAccountInput): Promise<AccountView> {
    const account = await this.#writableStore().add(input);
    const runtime = this.#track(account);
    this.#log("info", account.id, "Đã thêm vào danh sách tài khoản.");
    this.#emitState();
    return this.#view(runtime);
  }

  /** Removes an account, closing its session first if one is open. */
  public async removeAccount(accountId: string): Promise<void> {
    const runtime = this.#require(accountId);
    if (runtime.status !== "offline") await this.logout(accountId);
    await this.#writableStore().remove(accountId);
    this.#accounts.delete(accountId);
    this.#log("info", accountId, "Đã xoá khỏi danh sách tài khoản.");
    this.#emitState();
  }

  /**
   * Shows this account's session, doing whichever of the two is needed:
   * opening a window for a session that is running in the background, or
   * raising the window it already has.
   */
  public async reveal(accountId: string): Promise<AccountView> {
    const runtime = this.#require(accountId);
    if (this.#options.neverReveal === true) {
      throw new ControlError("This panel is running without a display, so sessions cannot be shown.");
    }
    if (runtime.session === null || runtime.status !== "online") {
      throw new ControlError(`"${accountId}" is not signed in.`);
    }
    if (runtime.moving) throw new ControlError(`"${accountId}" is already being moved.`);

    if (runtime.visible) {
      await runtime.session.session.bringToFront();
      return this.#view(runtime);
    }

    await this.#moveSession(runtime, true);
    const moved = runtime.session;
    if (moved !== null && runtime.status === "online") await moved.session.bringToFront();
    return this.#view(runtime);
  }

  /** Puts a visible session back into the background browser. */
  public async hide(accountId: string): Promise<AccountView> {
    const runtime = this.#require(accountId);
    if (!runtime.visible || runtime.session === null) return this.#view(runtime);
    if (runtime.moving) throw new ControlError(`"${accountId}" is already being moved.`);
    await this.#moveSession(runtime, false);
    return this.#view(runtime);
  }

  /**
   * Moves a signed-in session between the background and visible browsers.
   *
   * `headless` is fixed when a browser is launched, so a session cannot simply
   * be shown: it is closed in one browser and reopened in the other, carrying
   * its cookies across through the saved storage state. The game sees a page
   * reload, not a fresh sign-in.
   *
   * Running tasks are stopped first and restarted afterwards. They hold a
   * reference to the old session, and letting a task click into a page that is
   * being closed is exactly the kind of race worth designing out.
   */
  async #moveSession(runtime: AccountRuntime, toVisible: boolean): Promise<void> {
    const accountId = runtime.account.id;
    const wasRunning = [...runtime.loops.keys()];

    runtime.moving = true;
    this.#emitState();
    this.#log("info", accountId, toVisible ? "Đang mở cửa sổ cho phiên này…" : "Đang đưa phiên về chạy ngầm…");

    try {
      for (const taskId of wasRunning) this.stopTask(accountId, taskId);
      await this.#waitForLoops(runtime);

      const previous = runtime.session;
      if (previous !== null) {
        // Carry cookies across; without this the new context starts signed out.
        await previous.session.saveStorageState().catch(() => null);
        await this.#managers.get(runtime.visible)?.close(accountId);
      }
      runtime.session = null;
      runtime.visible = toVisible;

      const manager = await this.#ensureManager(toVisible);
      const entry = await manager.open(runtime.account);
      if (entry.state !== "ready") {
        runtime.status = "error";
        runtime.error = entry.error ?? "Could not reopen the session.";
        this.#log("error", accountId, runtime.error);
        return;
      }

      runtime.session = entry;
      runtime.resumedSession = entry.auth?.reusedSession ?? false;
      await this.#options.adapter.ensureReady(entry.session).catch(() => false);
      await this.refresh(accountId);
    } finally {
      runtime.moving = false;
      this.#emitState();
    }

    for (const taskId of wasRunning) {
      try {
        this.startTask(accountId, taskId);
      } catch (error) {
        this.#log("warn", accountId, `Không bật lại được task: ${message(error)}`, taskId);
      }
    }
  }

  /** Waits for this account's task loops to unwind after a stop request. */
  async #waitForLoops(runtime: AccountRuntime, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (runtime.loops.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (runtime.loops.size > 0) {
      this.#log("warn", runtime.account.id, "Một task không dừng kịp; vẫn chuyển phiên.");
      runtime.loops.clear();
      runtime.stopping.clear();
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
    await Promise.all([this.#taskState.load(), this.#taskOptions.load()]);
  }

  /**
   * Options the operator can tick for a task, read from that account's live
   * session. Needs the account to be signed in: the list depends on the
   * character, so there is nothing to read without one.
   */
  public async taskChoices(accountId: string, taskId: string): Promise<readonly TaskChoice[]> {
    const runtime = this.#require(accountId);
    this.#task(taskId);
    if (runtime.session === null || runtime.status !== "online") {
      throw new ControlError(`"${accountId}" chưa đăng nhập, không đọc được danh sách.`);
    }
    return await this.#options.adapter.listTaskChoices(runtime.session.session, taskId);
  }

  /** Current settings for one task on one account. */
  public taskOptions(accountId: string, taskId: string): Readonly<Record<string, unknown>> {
    this.#require(accountId);
    this.#task(taskId);
    return this.#taskOptions.get(accountId, taskId);
  }

  /**
   * Saves settings for one task on one account.
   *
   * A running loop keeps the settings it started with - the task reads them
   * once per run through its context - so a change applies from the next run.
   */
  public async setTaskOptions(
    accountId: string,
    taskId: string,
    options: Record<string, unknown>,
  ): Promise<AccountView> {
    const runtime = this.#require(accountId);
    this.#task(taskId);
    await this.#taskOptions.set(accountId, taskId, options);
    // New settings may well give it something to do again.
    await this.#taskState.setExhausted(accountId, taskId, false);
    this.#log("info", accountId, "Đã lưu thiết lập.", taskId);
    this.#emitState();
    return this.#view(runtime);
  }

  /**
   * Launches one of the two browsers on first use. Concurrent callers share
   * the launch.
   *
   * The headless browser does the unattended work; the headed one exists only
   * so the operator can watch or take over. They are separate processes
   * because `headless` is fixed at launch and cannot be changed afterwards.
   */
  async #ensureManager(visible: boolean): Promise<AccountSessionManager> {
    const existing = this.#managers.get(visible);
    if (existing !== undefined && this.#runtimes.get(visible)?.isLaunched === true) return existing;

    let starting = this.#starting.get(visible);
    if (starting === undefined) {
      starting = (async () => {
        this.#log("info", null, visible ? "Đang mở trình duyệt hiện…" : "Đang khởi động trình duyệt ngầm…");
        const scale = this.#options.backgroundScale ?? 1;
        const runtime = new PlaywrightBrowserRuntime(
          {
            ...this.#options.runtimeOptions,
            headless: !visible,
            viewport: visible
              ? shrink(this.#options.runtimeOptions.viewport, this.#options.revealScale ?? 1)
              : this.#options.runtimeOptions.viewport,
            // Only the background browser is cut back: its pixels are never
            // seen, and painting them is what costs the CPU. A revealed
            // window keeps full rendering so the game looks right.
            deviceScaleFactor: visible ? this.#options.runtimeOptions.deviceScaleFactor : scale,
            extraArgs: visible
              ? (this.#options.runtimeOptions.extraArgs ?? [])
              : [...(this.#options.runtimeOptions.extraArgs ?? []), ...HEADLESS_ONLY_ARGS],
          },
          this.#logger,
        );
        await runtime.launch();
        this.#runtimes.set(visible, runtime);
        this.#managers.set(
          visible,
          new AccountSessionManager({
            runtime,
            authenticator: this.#options.adapter,
            store: this.#options.store,
            logger: this.#logger,
            concurrency: 1,
          }),
        );
      })();
      this.#starting.set(visible, starting);
    }

    try {
      await starting;
    } finally {
      this.#starting.delete(visible);
    }
    const manager = this.#managers.get(visible);
    if (manager === undefined) throw new Error("Browser runtime failed to start.");
    return manager;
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
    for (const manager of this.#managers.values()) await manager.closeAll();
    for (const runtime of this.#runtimes.values()) await runtime.close();
    this.#managers.clear();
    this.#runtimes.clear();
    for (const runtime of this.#accounts.values()) {
      runtime.status = "offline";
      runtime.session = null;
      runtime.game = null;
      runtime.onlineSince = null;
      runtime.visible = false;
      runtime.moving = false;
    }
    this.#emitState();
  }

  // --- account actions -------------------------------------------------------

  /**
   * Signs an account in, in the background browser.
   *
   * No window appears: tasks do not need one, and ten accounts each opening a
   * window on sign-in is unusable. Call `reveal()` when you want to see or
   * take over a session.
   */
  public async login(accountId: string): Promise<AccountView> {
    const runtime = this.#require(accountId);
    if (runtime.status === "online") return this.#view(runtime);
    if (runtime.status === "connecting") throw new ControlError(`"${accountId}" is already signing in.`);

    runtime.status = "connecting";
    runtime.error = null;
    this.#emitState();
    this.#log("info", accountId, "Đang đăng nhập…");

    try {
      const manager = await this.#ensureManager(runtime.visible);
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
      this.#log("info", accountId, runtime.resumedSession ? "Khôi phục phiên đã lưu." : "Đã đăng nhập.");

      // Get as far as the world view, but never force past a screen the
      // operator may want to handle themselves (character select, for example).
      const inWorld = await this.#options.adapter.ensureReady(entry.session).catch(() => false);
      if (!inWorld) this.#log("warn", accountId, "Đã đăng nhập nhưng chưa vào thế giới — bấm Hiện phiên để thao tác.");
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
    if (runtime.session !== null) await this.#managers.get(runtime.visible)?.close(accountId);
    runtime.session = null;
    runtime.status = "offline";
    runtime.game = null;
    runtime.onlineSince = null;
    runtime.error = null;
    runtime.visible = false;
    this.#log("info", accountId, "Đã đóng phiên.");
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
      this.#log("warn", accountId, `Không đọc được trạng thái game: ${message(error)}`);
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
      logger: this.#scopedLogger(accountId, taskId),
      // Five minutes, not thirty seconds: a pass opens game panels and reads
      // the DOM, so waking ten times more often than needed is pure cost. A
      // stop request still interrupts the sleep immediately.
      maxSleepMs: 5 * 60_000,
      onPass: (results) => {
        for (const result of results) runtime.lastResults.set(result.taskId, result);
        void this.refresh(accountId).catch(() => undefined);
        this.#emitState();
      },
    });
    runtime.loops.set(taskId, loop);
    this.#log("info", accountId, `Đã bật "${task.displayName}".`, taskId);
    this.#emitState();

    const context: TaskContext = {
      account: runtime.account,
      session,
      logger: this.#scopedLogger(accountId, taskId),
      dryRun: false,
      options: this.#taskOptions.get(accountId, taskId),
    };

    // Fire and forget: the loop owns its own lifetime and reports through events.
    void loop
      .run([context])
      .catch((error: unknown) => {
        this.#log("error", accountId, `Lỗi: ${message(error)}`, taskId);
      })
      .finally(() => {
        void this.#release(task, context, accountId, taskId).finally(() => {
          runtime.loops.delete(taskId);
          runtime.stopping.delete(taskId);
          this.#log("info", accountId, "Đã dừng.", taskId);
          this.#emitState();
        });
      });

    return this.#view(runtime);
  }

  /**
   * Lets a task hand back whatever it is holding.
   *
   * Best-effort by design: the loop has already ended, and a session that has
   * been closed or moved must not turn this into a reported failure.
   */
  async #release(
    task: AutomationTask,
    context: TaskContext,
    accountId: string,
    taskId: string,
  ): Promise<void> {
    if (task.release === undefined) return;
    try {
      await task.release(context);
    } catch (error) {
      this.#log("warn", accountId, `Không dọn được giao diện: ${message(error)}`, taskId);
    }
  }

  public stopTask(accountId: string, taskId: string): AccountView {
    const runtime = this.#require(accountId);
    const loop = runtime.loops.get(taskId);
    if (loop === undefined) return this.#view(runtime);
    runtime.stopping.add(taskId);
    loop.stop("stopped from the control panel");
    this.#log("info", accountId, "Đang dừng…", taskId);
    this.#emitState();
    return this.#view(runtime);
  }

  // --- state -----------------------------------------------------------------

  public state(): ControlState {
    return {
      gameId: this.#options.gameId,
      canReveal: this.#options.neverReveal !== true,
      registryWritable: (this.#options.store as Partial<FileAccountStore>).writable === true,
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
      visible: runtime.visible,
      moving: runtime.moving,
      game: runtime.game,
      tasks: this.#options.tasks.map((task) => this.#taskView(runtime, task)),
    };
  }

  #taskView(runtime: AccountRuntime, task: AutomationTask): TaskView {
    const state = this.#taskState.get(runtime.account.id, task.id);
    const limits = resolveLimits(task);
    const decision = gate(state, limits);
    const result = runtime.lastResults.get(task.id) ?? null;
    const saved = this.#taskOptions.get(runtime.account.id, task.id);
    const schema = task.optionsSchema ?? null;
    const selected = schema === null ? undefined : saved[schema.choicesKey];

    return {
      taskId: task.id,
      displayName: task.displayName,
      configurable: task.configurable === true,
      selectedCount: Array.isArray(selected) ? selected.length : 0,
      optionsSchema: schema,
      running: runtime.loops.has(task.id),
      stopping: runtime.stopping.has(task.id),
      runsToday: state.runsToday,
      dailyLimit: limits.dailyLimit,
      minIntervalMs: limits.minIntervalMs,
      lastOutcome: state.lastOutcome,
      lastDetail: result?.detail ?? null,
      lastRunAt: state.lastRunAt,
      exhausted: state.exhausted,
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

  #log(level: LogLevel, accountId: string | null, text: string, taskId: string | null = null): void {
    const entry: LogEntry = { at: new Date().toISOString(), level, accountId, taskId, message: text };
    this.#logBuffer.push(entry);
    const limit = this.#options.logBufferSize ?? 200;
    while (this.#logBuffer.length > limit) this.#logBuffer.shift();
    this.#emit({ type: "log", entry });
  }

  /**
   * Mirrors a task's own logging into the UI stream, tagged with both ids.
   *
   * Tasks and the runner prefix their lines with the account and task names;
   * the UI shows those as columns, so the prefixes are stripped rather than
   * printed twice.
   */
  #scopedLogger(accountId: string, taskId: string | null = null): Logger {
    const accountPrefix = `[${accountId}] `;
    const taskPrefix = taskId === null ? null : `${taskId}: `;
    const forward = (level: LogLevel) => (text: string): void => {
      let message = text.startsWith(accountPrefix) ? text.slice(accountPrefix.length) : text;
      if (taskPrefix !== null && message.startsWith(taskPrefix)) message = message.slice(taskPrefix.length);
      this.#log(level, accountId, message, taskId);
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

/**
 * Scales a viewport down, with a floor the game still works at.
 *
 * Measured on the live client: 800x450 enters the world and reads the HUD;
 * 640x360 fails to enter it at all. Shrinking past that would trade a window
 * the operator cannot use for resources they did not need to save.
 */
const MIN_USABLE_VIEWPORT = { width: 800, height: 450 } as const;

const shrink = (viewport: Size, scale: number): Size => {
  if (scale >= 1) return viewport;
  return {
    width: Math.max(MIN_USABLE_VIEWPORT.width, Math.round(viewport.width * scale)),
    height: Math.max(MIN_USABLE_VIEWPORT.height, Math.round(viewport.height * scale)),
  };
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const consoleLogger = (): Logger => ({
  debug: () => undefined,
  info: (text) => console.log(text),
  warn: (text) => console.warn(text),
  error: (text) => console.error(text),
});

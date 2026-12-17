# Phase 4 - Control Panel

Status: **complete**. A local web UI for the account registry, sessions and
tasks, with each account's game running in its own window you can take over at
any time.

## The shape of it

```text
browser tab  ──HTTP/SSE──►  apps/server  ──►  Orchestrator  ──►  one Chromium
(control panel)                                                   window per account
```

### Sessions run in the background by default

Signing in does **not** open a window. Tasks do not need one, and ten accounts
each popping up a browser on sign-in is unusable. A session lives in a headless
browser until you ask to see it.

**Hiện phiên** does whichever of two jobs is needed, so the operator never has
to think about which:

- session running in the background → open a window for it;
- window already open → raise it above the others.

**Ẩn phiên** sends it back to the background.

That window is not a recording or a stream - it is the real session, so you can
click in it while a task is running.

### Why two browsers

`headless` is fixed when Chromium launches and cannot be changed afterwards, so
a background session cannot simply be "shown". The orchestrator runs **two
browser processes** - one headless for background work, one headed launched
lazily on the first reveal - and *moves* a session between them:

```text
save storage state → close context in browser A → open context in browser B
                   → cookies restored → page reloads → back where it was
```

The game sees a page reload, not a fresh sign-in. Moving takes a few seconds,
which is why it only ever happens when the operator asks.

**Running tasks are stopped before the move and restarted after.** They hold a
reference to the old session, and letting a task click into a page that is
being closed is exactly the kind of race worth designing out. Quota is
persisted, so nothing is lost - the log shows the whole sequence:

```text
Returning this session to the background…
Stopping task "pet-arena"…
Loop finished after 2 pass(es): 0 performed, 2 skipped, 0 failed - stopped from the control panel
Task "Đấu pet (pet arena)" started.
```

`--no-display` (or `--headless`) tells the panel it may never open a window, in
which case **Hiện phiên** is hidden and the API refuses it.

## Running it

```bash
pnpm ui                      # headed, port 4173
pnpm ui --port=4199          # different port
pnpm ui --headless           # no game windows (server box)
pnpm ui --strategy=lowest-win-rate
```

### Layout

**One row per account.** With ten accounts and several tasks each, a grid of
cards stops being scannable - the eye has to hunt for the one that needs
attention. A row puts the same facts on a single line:

```text
▸ ● Redduss · LV70     Tiên Lạp Thành    [Đấu pet 7/20] [Phụ bản 8/60]   [Hiện phiên] [⋯]
     namdongngac3·S1
```

The task chips carry the per-task state (green = running, dimmed = out of
runs today, red = last run failed) and `runsToday/dailyLimit`, so a glance
down the column answers "is anything stuck?" without expanding anything.

Clicking a row - or a chip - opens a detail panel with two panes: the tasks on
the left, that account's log on the right.

### Finished for today

A task that has nothing left to do until midnight **stops its own loop** and is
tagged, rather than waking every few minutes to find the same answer:

```text
Phụ bản hằng ngày  [xong hôm nay]  4/60
đã xong, mai chạy lại — 1 mục đã chọn — đã chạy đủ 3 lần cho mọi phụ bản đã chọn
```

Its chip in the row shows `✓` instead of a count, and the start button is
disabled.

This needs a signal of its own because **a task's real limit is often not the
one the scheduler counts**. The dungeon sweep is capped at three runs *per
dungeon*; its scheduler quota of 60 sweeps can be nowhere near spent while
there is genuinely nothing left to start. `TaskProbe.exhausted` is how a task
says so, `TaskState.exhausted` persists it, and `gate()` then short-circuits
before the task is even probed again.

The flag resets with the day, and is cleared when the task's settings change -
ticking another dungeon should make it runnable again.

### Scoping the log

Logs are tagged with both `accountId` and `taskId`, so each account shows only
its own and can narrow to one task. Clicking a task in the detail pane (or its
chip in the row) filters the log to it; clicking again, or **Tất cả task**,
clears the filter.

The split is kept client-side: the server streams one flat list, and bucketing
it in the browser means switching filters is instant and needs no round trip.
The log auto-scrolls only when it is already at the bottom, so reading back
through history is not yanked away by the next line.

### Per account

| | |
| --- | --- |
| **Đăng nhập** | Signs the account in, in the background. No window appears. Resumes a saved session when one exists. |
| **Hiện phiên** | Opens a window for the session, or raises it if one is already open. |
| **Ẩn phiên** | Returns the session to the background browser. |
| **Đóng phiên** | Ends the session and stops its tasks. |
| **Làm mới** | Re-reads the character, map, pet and open dialogs. |
| **Chạy / Dừng** | Starts or stops a task for that account alone. |
| **Xoá** | Removes the account from the registry (offline accounts only). |

**+ Thêm tài khoản** opens a dialog that writes straight into `accounts.json`.

The card shows character, level, map, coordinates, pet, VIP, the game's own
auto toggle, online count and any dialog currently covering the view. Task rows
show `runsToday/dailyLimit` and a live countdown to the next eligible run.

A log panel streams everything the orchestrator and tasks emit.

## Why a long-lived orchestrator

The CLI opens a browser, does one thing and exits. A panel needs the opposite:
sessions that outlive any single HTTP request, because the whole point is a
window you can keep interacting with. `Orchestrator` owns that lifetime -
browser launch (lazy, on first login), per-account session state, per-account
task loops, and an event stream for the UI.

It stays game-agnostic by depending on adapter interfaces only:

| Interface | What the orchestrator needs it for |
| --- | --- |
| `GameAuthenticator` | signing in |
| `GameSessionPreparer` | `ensureReady` - drive as far as possible unattended |
| `GameStatusProvider` | `summarise` - a compact, display-ready status |

`ensureReady` returning `false` is **not** an error. Some steps legitimately
need a human (character select, a notice to acknowledge), and the panel says
"chưa vào thế giới — bạn thao tác trong cửa sổ game" rather than guessing.

## Managing the registry from the panel

`FileAccountStore` is now writable when it was loaded from a file:

- `add()` validates exactly as the constructor does, so a value typed into the
  dialog cannot produce a file the next load would reject - same id pattern
  (`[A-Za-z0-9._-]+`, because the id becomes a session file name), same
  non-empty username/password rule, plus a duplicate check.
- `remove()` closes any open session first.
- Both persist the whole registry with mode `0600`.
- A failed write rolls the in-memory change back, so disk and memory never
  disagree about which accounts exist.
- An absent `accounts.json` is still a writable destination: the panel can
  create it. A registry that came from `.env` is read-only, reported as
  `registryWritable: false`, and the UI hides its add/remove controls.

**Caveat:** persisting rewrites the file from memory, so hand-edits made while
the panel is running are overwritten.

## Transport

Server-sent events, not WebSockets: the traffic is one-directional (server →
UI), SSE reconnects on its own, and it needs no dependency. Actions go over
plain `POST`. The client re-renders once a second so countdowns stay honest
without extra server chatter.

## Security

The panel drives real accounts and has **no authentication**, so:

- It binds `127.0.0.1` only. Not configurable to `0.0.0.0` by accident.
- Static file serving refuses anything that escapes `public/` - a traversal bug
  would otherwise hand out `accounts.json`.
- Account ids in routes are constrained to `[A-Za-z0-9._-]+`.
- Credentials never cross the API: `AccountView` is built from `Account`, which
  carries no secrets by construction.

Tests cover the loopback binding, three traversal attempts, and that
`/api/state` contains no password field.

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/state` | Full state plus the recent log buffer |
| `GET` | `/api/events` | SSE stream of `state` and `log` events |
| `POST` | `/api/accounts/:id/login` | Open the window and sign in |
| `POST` | `/api/accounts/:id/logout` | Close the session |
| `POST` | `/api/accounts/:id/refresh` | Re-read game status |
| `POST` | `/api/accounts/:id/reveal` | Open a window for the session, or raise the existing one |
| `POST` | `/api/accounts/:id/hide` | Return the session to the background |
| `POST` | `/api/accounts` | Add an account to the registry |
| `DELETE` | `/api/accounts/:id` | Remove an account from the registry |
| `POST` | `/api/accounts/:id/tasks/:taskId/start` | Start a task (`dailyLimit`, `intervalMinutes` optional) |
| `POST` | `/api/accounts/:id/tasks/:taskId/stop` | Request a stop |

Task overrides sent from the UI still pass through `resolveLimits`, so they can
only make automation gentler.

## Five bugs worth recording

### 1. `data-status` on two elements at once

`card.querySelector("[data-dot]").dataset.status = …` *added* a `data-status`
attribute to the status dot, which then matched `querySelector("[data-status]")`
before the real tag did - so the status text was written into the dot and
rendered on top of the card title. The dot now uses `data-state`.

### 2. `hidden` silently did nothing

`.facts` sets `display: grid` and `.error` sets `display: block`, both of which
beat the `[hidden]` attribute's default `display: none`. Empty panels stayed
visible as bare outlines. Fixed with an explicit `[hidden] { display: none !important; }`.

### 3. "Stop" looked like it had not worked

`stopTask` only signals the loop; the loop unwinds asynchronously, so the
response still reported `running: true` and the button stayed on "Dừng".
`TaskView` now carries `stopping`, and the UI shows "Đang dừng…".

### 4. Empty required fields were flagged red on open

`.field input:invalid:not(:placeholder-shown)` was meant to delay the error
styling, but the username and password inputs have no placeholder - so
`:placeholder-shown` was false and `:invalid` applied immediately. Every fresh
dialog opened with two red boxes. Now `:user-invalid`, which only applies after
the operator has interacted.

### 5. "Xoá" took a row to itself

Four buttons do not fit a 320px card, so the disabled delete button wrapped
onto its own line. It is now hidden while a session is open rather than greyed
out - deleting an account you are signed into is not something to offer anyway.

## Tests

**351 passing**, all offline. Phase 4 added 73:

- `tests/unit/orchestrator.test.ts` (22) - initial state, task views, unknown
  account/task rejection, refusing to start a task before sign-in, event
  delivery and unsubscribe, surviving a throwing subscriber, idempotent
  logout/shutdown, registry add/remove with tracking, read-only registry
  refusal, focus without a window
- `tests/integration/control-server.test.ts` (27) - loopback binding, state
  endpoint and its cache headers, no credentials in responses, static serving
  and content types, three path-traversal attempts, API error codes, SSE
  handshake, registry add/remove round trip and its four rejection cases
- `tests/unit/accounts.test.ts` (+19) - writable detection, persistence and
  `0600` mode, defaults for blank optional fields, duplicate and unsafe ids,
  rollback on a failed write, full field round trip through the file

## Not done

- No authentication. Loopback-only is the whole security model; do not expose
  the port.
- The panel does not pause a task while you interact with the window. Both you
  and the automation drive the same session, so a click of yours during a task
  pass can interleave. Stop the task first if that matters.
- Moving a session takes a few seconds and reloads the game page. Tasks are
  stopped and restarted around it, so a pass in flight is abandoned (its quota
  is untouched - only confirmed runs count).
- Both browsers stay running once the headed one has been launched; it is not
  shut down when the last window is hidden.
- Task overrides (`dailyLimit`, `intervalMinutes`) are accepted by the API but
  have no UI control yet.
- The log buffer is per browser session: reloading the page starts from the
  server's recent-log buffer, not full history. Nothing is written to disk.
- No editing an existing account - remove and re-add instead.
- Enabling/disabling an account is in the data model but has no UI control.
- One game. `MagicCampusAdapter` is wired in `main.ts`; a second game means a
  second entry point or a `--game` flag.

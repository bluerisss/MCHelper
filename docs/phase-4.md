# Phase 4 - Control Panel

Status: **complete**. A local web UI for the account registry, sessions and
tasks, with each account's game running in its own window you can take over at
any time.

## The shape of it

```text
browser tab  ──HTTP/SSE──►  apps/server  ──►  Orchestrator  ──►  one Chromium
(control panel)                                                   window per account
```

Two browsers are involved and it matters which is which:

- **The control panel** is a page you open yourself at `http://127.0.0.1:4173`.
- **Each account's game** opens as a *separate Chromium window*, driven by
  Playwright. That window is not a recording or a stream - it is the real
  session, so you can click in it while a task is running, and you see exactly
  what the automation is doing.

This is why the server defaults to **headed** mode. `--headless` is still there
for a machine with no display, but then there is nothing to watch.

## Running it

```bash
pnpm ui                      # headed, port 4173
pnpm ui --port=4199          # different port
pnpm ui --headless           # no game windows (server box)
pnpm ui --strategy=lowest-win-rate
```

Then open the URL it prints. Per account the panel gives you:

| | |
| --- | --- |
| **Đăng nhập** | Opens that account's window and signs it in. Resumes a saved session when one exists. |
| **Đóng phiên** | Closes the window and stops its tasks. |
| **Làm mới** | Re-reads the character, map, pet and open dialogs. |
| **Chạy / Dừng** | Starts or stops a task for that account alone. |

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
| `POST` | `/api/accounts/:id/tasks/:taskId/start` | Start a task (`dailyLimit`, `intervalMinutes` optional) |
| `POST` | `/api/accounts/:id/tasks/:taskId/stop` | Request a stop |

Task overrides sent from the UI still pass through `resolveLimits`, so they can
only make automation gentler.

## Three bugs worth recording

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

## Tests

**307 passing**, all offline. Phase 4 added 29:

- `tests/unit/orchestrator.test.ts` (13) - initial state, task views, unknown
  account/task rejection, refusing to start a task before sign-in, event
  delivery and unsubscribe, surviving a throwing subscriber, idempotent
  logout/shutdown
- `tests/integration/control-server.test.ts` (16) - loopback binding, state
  endpoint and its cache headers, no credentials in responses, static serving
  and content types, three path-traversal attempts, API error codes, SSE
  handshake delivering the initial state

## Not done

- No authentication. Loopback-only is the whole security model; do not expose
  the port.
- The panel does not pause a task while you interact with the window. Both you
  and the automation drive the same session, so a click of yours during a task
  pass can interleave. Stop the task first if that matters.
- Task overrides (`dailyLimit`, `intervalMinutes`) are accepted by the API but
  have no UI control yet.
- One game. `MagicCampusAdapter` is wired in `main.ts`; a second game means a
  second entry point or a `--game` flag.

# GamePilot Architecture

Status: **Phase 3** (unattended tasks) on top of Phase 2 (multi-account
sessions, HUD interaction layer) and Phase 1 (discovery, browser runtime). This document describes what
exists today and the seams that later phases attach to. Phase-specific findings
live in `docs/discovery-report.md`, `docs/phase-2.md` and `docs/phase-3.md`.

## Design goals

1. **One runtime, many games.** Browser mechanics are solved once; each game
   contributes an adapter.
2. **Nothing game-specific below the adapter layer.** `core` and
   `browser-runtime` contain no mention of Magic Campus.
3. **Observation before action.** Phase 1 describes the game. It does not play it.
4. **Honest output.** Anything that could not be established is reported as
   unknown rather than inferred.

## Module graph

```text
apps/cli
   │  commands, run orchestration, Markdown/JSON reports
   ├──────────────────┬───────────────────┐
   ▼                  ▼                   ▼
packages/          packages/accounts   packages/scheduler
  game-adapters/     │ registry,         │ quotas, pacing,
  magic-campus       │ session manager   │ state, the loop
   │ ← the only      │ ← game-agnostic:  │ ← game-agnostic:
   │   module that   │   GameAuthenticator│   AutomationTask
   │   knows this    │                   │
   │   game          │                   │
   │ selectors, HUD, │                   │
   │ tasks, login    │                   │
   └─────────────────┴─────────┬─────────┘
                               ▼
packages/browser-runtime                ← Playwright lives here and nowhere else
   │  runtime, session, canvas + UI inspectors, environment probe,
   │  overlay scanner, safe click, storage-state persistence
   ▼
packages/core                           ← zero runtime dependencies
      interfaces, coordinate maths, redaction, config, artifact paths
```

Dependencies point one way only. `core` imports nothing; `browser-runtime`
imports `core` and Playwright; an adapter imports both but is imported by
neither.

## Core interfaces

Defined in `packages/core/src/types/`. These are the contracts later phases
build against.

### `BrowserRuntime`

Owns the browser process and hands out isolated sessions.

```ts
interface BrowserRuntime {
  readonly options: BrowserRuntimeOptions;
  readonly isLaunched: boolean;
  launch(): Promise<void>;
  createSession(options?: SessionOptions): Promise<BrowserSession>;
  close(): Promise<void>;   // idempotent
}
```

One session == one browser context == one page. That equivalence is what makes
multi-account work in a later phase a matter of creating N sessions rather than
a redesign: contexts already have separate cookies, storage and cache.

### `BrowserSession`

The narrow surface an adapter is allowed to use: `navigate`, `screenshot`,
`evaluate`, `click`, `fill`, `elementBounds`, `waitForSelector`, `diagnostics`,
and a handful of similar primitives. It is deliberately *not* a Playwright
`Page`. An adapter written against it keeps working if the runtime is ever
replaced, and it cannot reach for capabilities Phase 1 has not sanctioned.

### `GameAdapter`

```ts
interface GameAdapter {
  readonly metadata: GameMetadata;
  open(session: BrowserSession): Promise<GameObservation>;
  observe(session: BrowserSession): Promise<GameObservation>;
  captureViews(session: BrowserSession, prefix: string): Promise<readonly ScreenshotResult[]>;
}
```

`GameMetadata` declares `capabilities`, so a future orchestrator can ask an
adapter what it supports rather than assuming. The Magic Campus adapter declares
`discovery`, `canvas-inspection`, `dry-run-click`, `authenticated-session` -
and nothing about farming or quests.

### `GameObservation`

One timestamped snapshot of what is observable: URL, title, viewport, load
state, rendering technology, canvases, iframes, game area, overlays,
diagnostics, and free-text notes. It is the unit that future phases will diff
over time to detect state changes.

### `CanvasInfo`

Records the backing store (`width`/`height`), the CSS box
(`cssWidth`/`cssHeight`), the viewport-space `bounds`, the observed
`contextType`, and the derived `scaleX`/`scaleY` with a `hasCoordinateScaling`
flag. The split matters: a canvas rendered at 800x600 into a 400x300 CSS box
needs every click coordinate scaled by 2, and getting that wrong is the most
common source of "my automation clicks the wrong thing".

## How rendering technology is determined

Guessing from the DOM is unreliable, and probing `getContext()` after the fact
would *create* a context on an unused canvas - changing the page.

Instead the runtime installs an init script before any game code runs that wraps
`HTMLCanvasElement.prototype.getContext` as a pass-through recorder: it notes
the requested type and always delegates to the original with the original
arguments. `OffscreenCanvas` and `transferControlToOffscreen` are covered too,
so a worker-driven WebGL game is still attributable to its visible canvas.

A canvas with no recorded call reports `contextType: "unknown"` and
`contextEvidence: "undetermined"` rather than a guess.

> **Toolchain note.** The runtime also injects a tiny `__name` identity shim
> (`TOOLCHAIN_SHIM_SOURCE`). esbuild-based TypeScript loaders rewrite named
> inner functions to `__name(fn, "fn")`, and Playwright ships page functions to
> the browser via `toString()`, so without the shim every `evaluate` containing
> a named inner function throws `ReferenceError: __name`. It is authored as a
> raw string because as TypeScript it would be rewritten by the transform it
> exists to compensate for.

## Safety model

| Concern | Mechanism |
| --- | --- |
| Credentials in source | Config comes from env/`.env` only; `.env` is gitignored. `GamePilotConfig.credentials` is `null` unless both username and password are set. |
| Credentials in logs | `createLogger` runs every message through `redactSecrets`. The discovery runner masks the username. `session.fill` passes the value straight to the browser and records nothing. |
| Secrets in artifacts | Console text, page errors and request URLs are redacted and truncated at collection time, before they reach any record. |
| Accidental clicks | `planClick` validates, screenshots and visualises - it never clicks. `executeClick` requires `confirmed: true`, a non-empty `authorizedBy`, and a plan that passed validation. |
| Repeated clicks | Executed plan ids are recorded; re-executing throws. There is no retry and no loop. |
| Hardcoded coordinates | Nothing in the codebase contains a fixed screen coordinate. Targets are derived from live bounding rects at run time. |
| Access controls | Nothing probes or circumvents login, CAPTCHA, rate limits or anti-cheat. HTTP errors are observed passively and never retried. |

## Adapter responsibility: layer discovery

`GameObservation` deliberately has no "UI layer" field. Where a game keeps its
DOM UI is a property of that game, so `MagicCampusAdapter.inspectUiLayers()`
owns it and feeds the result into `GameObservation.notes`.

Magic Campus moves its UI between two roots - `#ui` for pre-game screens,
`#stage` for the in-game HUD - with only one populated at a time. An adapter
that inspected a single root would report an empty UI in-game. If a second game
turns out to need the same shape, that is the point to promote it into `core`,
not before.

## Resource use

The game paints a WebGL canvas continuously. With no real GPU, Chromium
emulates one in software, and that emulation - not the automation - is where
almost all CPU goes. Measured with three signed-in accounts:

| | CPU | RAM |
| --- | --- | --- |
| Before | ~623% | 997 MB |
| After | ~90% | 762 MB |

Two changes, both applied **only to background sessions**:

1. **`--disable-webgl`** (plus `--disable-software-rasterizer`). The canvas
   stops painting; every task still works, because the HUD, dungeon panel and
   manor are all HTML overlaid on it. Biggest single win: ~155% → ~31% for one
   session.
2. **`deviceScaleFactor` 0.25** (`GAMEPILOT_BACKGROUND_SCALE`). Fewer pixels
   to rasterise, with CSS layout untouched - selectors and bounding boxes are
   unchanged. Measured 735% → 182% at full WebGL; the floor is clamped at 0.2
   because at 0.1 the client failed to enter the world.

A window the operator reveals keeps full rendering: it exists to be looked at.
That is also why a screenshot of a *background* session shows no game art.

It does open at **half the configured viewport** (`GAMEPILOT_REVEAL_SCALE`,
default 0.5, floored at 800x450 because the client cannot enter the world
below that). Measured, the saving is not what one would expect:

| Revealed window | CPU (20s sample) | RAM |
| --- | --- | --- |
| 1600x900 | 48% of a core | 881 MB |
| 800x450 | 45% of a core | 1105 MB |

Essentially nothing. A headed browser uses the **real GPU**, so pixel count is
cheap and what costs is the game's own JavaScript, which a smaller window does
not change. The RAM figures differ by more than the window does and are
dominated by run-to-run variance. The smaller window is worth having for the
screen space it leaves, not for the resources it saves - unlike the background
sessions above, where WebGL emulation made the pixel count decisive.

The control panel's task loop also wakes at most every five minutes rather
than every thirty seconds; a pass opens game panels, so waking ten times more
often than needed was pure cost. A stop request still interrupts the sleep.

## Artifacts

`ensureArtifactDirs` creates `screenshots/`, `metadata/` and `reports/` under
the configured root (resolved against the workspace root, not the process cwd,
so package scripts and the CLI agree). Screenshots are
`<slug>__<iso-timestamp>.png`; every capture produces a `ScreenshotResult` with
path, byte size, capture time, viewport and clip rect.

## Testing strategy

| Layer | Approach |
| --- | --- |
| Pure logic (coordinates, redaction, config, signature diffing, technology derivation) | Plain unit tests. |
| Runtime, canvas inspection, screenshots, diagnostics, safe click | Real Chromium against a local HTTP fixture server (`tests/fixtures/server.ts`). |
| Magic Campus adapter | Local fixtures that reproduce the markup observed on the live site (`portal-page.html`, `client-page.html`), including a stand-in login flow. |

No test reaches the live game or uses a real account, so the suite runs offline
and cannot be broken by someone else's deployment.

## Multi-account (Phase 2)

One browser context per account is the entire isolation mechanism - contexts
never share cookies, storage or cache, so there is no token juggling and no
shared global state.

`AccountSessionManager` adds only orchestration: bounded concurrency so a login
burst does not hammer the game's servers, per-account status, and failure
isolation so one bad password cannot abort a batch. It stays game-agnostic by
depending on `GameAuthenticator`, which the adapter implements.

Sessions persist per account under `storageStateDir` keyed by account id. The
files hold the game's auth cookie, so they are written `0600` and the id is
validated before it becomes a file name.

## UI interaction (Phase 2)

`UiElementSpec` → `inspectUiElements()` → `UiElementInfo` resolves a catalogue
of stable keys against the live page in one round-trip, reporting existence,
visibility, `pointer-events`, bounds, and whether anything covers the element.

`planElementClick()` then targets a catalogue entry rather than a coordinate
and delegates to the Phase 1 safety chain unchanged. Interaction with a game's
menus should go through this; coordinates are for canvas world-space only.

Where a game keeps its UI, and what the keys mean, is adapter territory -
`MAGIC_CAMPUS_HUD` is a Magic Campus artefact, not a core concept.

## Unattended tasks (Phase 3)

`AutomationTask` is the seam between the scheduler and the game. The scheduler
owns quotas, pacing, persistence and the loop; the task owns one action and
knows nothing about scheduling.

```text
TaskLoop                 wakes when the soonest account is due
  └─ runTaskOnce         local gate -> probe -> run -> record
       ├─ gate()         daily count + minimum interval, before touching the page
       ├─ task.probe()   the game's own allowance and cooldown
       └─ task.run()     exactly one action, via planElementClick/executeClick
```

Four properties are deliberate:

1. **A task has no inner loop.** Pacing is the runner's job, so a selector
   change cannot become a runaway.
2. **The game's own numbers outrank local state.** Local counters are a second
   line of defence for when the page cannot be read.
3. **Overrides may only soften limits** (`resolveLimits`): a lower ceiling or a
   longer interval, never the reverse.
4. **Quota is consumed only on confirmed success.** A skip, block or failure
   must not eat the day's allowance.

State lives in `.gamepilot/tasks.json`, keyed by `<accountId>::<taskId>` and
stamped with the local day so counters reset themselves.

## What a later phase attaches to

- **More utilities:** a new class implementing `AutomationTask`. No scheduler
  change should be required - if one is, the abstraction was wrong.
- **Re-authentication:** nothing currently notices a session expiring
  mid-loop; the loop reports failures instead.
- **State tracking:** diff successive `HudSnapshot`s; `PageSignature` is the
  cheap generic version and already exists.
- **Additional games:** a new adapter package implementing `GameAdapter` and
  `GameAuthenticator`. `core`, `browser-runtime`, `accounts` and `scheduler`
  should all be untouched.

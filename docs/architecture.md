# GamePilot Architecture

Status: **Phase 2** (multi-account sessions and the HUD interaction layer) on
top of Phase 1 (discovery and browser runtime). This document describes what
exists today and the seams that later phases attach to. Phase-specific findings
live in `docs/discovery-report.md` and `docs/phase-2.md`.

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
   ├──────────────────────────────┐
   ▼                              ▼
packages/game-adapters/        packages/accounts
  magic-campus                   │  registry, multi-account session manager
   │  ← the only module            │  ← game-agnostic: talks to GameAuthenticator
   │    that knows this game       │
   │  selectors, HUD catalogue,    │
   │  login, observation assembly  │
   └──────────────┬────────────────┘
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

## What Phase 3 attaches to

- **Action layer:** a `GameAction` interface above `GameAdapter`, using
  `planElementClick`'s validation and hit-testing as its safety gate.
- **State tracking:** diff successive `HudSnapshot`s; `PageSignature` is the
  cheap generic version and already exists.
- **Scheduling:** `AccountSessionManager` already holds N live sessions; a
  scheduler drives them, it does not replace them.
- **Additional games:** a new adapter package implementing `GameAdapter` and
  `GameAuthenticator`. No change to `core`, `browser-runtime` or `accounts`
  should be required - if one is, the abstraction was wrong.

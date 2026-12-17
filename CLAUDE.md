# GamePilot - working notes

Multi-game browser automation platform. **Phases 1-4 complete**: discovery +
runtime; multi-account + HUD layer; unattended tasks (pet arena); local control
panel. Read `docs/architecture.md` before changing module boundaries,
`docs/phase-3.md` for the task layer and `docs/phase-4.md` for the panel.

## Commands

```bash
pnpm install      # installs deps + Chromium
pnpm test         # vitest: unit + Playwright integration (offline, no account)
pnpm typecheck    # tsc --noEmit, strict
pnpm accounts     # list the account registry (no browser)
pnpm status --accounts=all --dismiss-modals   # sign in N accounts, report HUD
pnpm hud --account=<id>                       # HUD catalogue availability
pnpm ui           # control panel (headed): a window per account
pnpm farm --task=pet-arena --accounts=all --dry-run --passes=1   # see, don't act
pnpm farm --task=pet-arena --accounts=all                        # run for real
pnpm discover     # live discovery: portal -> client -> world view
pnpm click        # dry-run click planner (clicks nothing by default)
```

Run a single test file with `npx vitest run tests/unit/coordinates.test.ts`.

## Architecture rules

- **Dependency direction is one-way:** `core` → `browser-runtime` → {`accounts`, `scheduler`, adapter} → app.
- **`scheduler` must stay game-agnostic.** It owns quotas, pacing and
  persistence; it knows nothing about pets. A new utility is a new
  `AutomationTask`, not a scheduler change.
- **`control` must stay game-agnostic too.** It depends on `GameAuthenticator`,
  `GameSessionPreparer` and `GameStatusProvider` - never on an adapter class.
- **The panel binds loopback only and has no auth.** Do not add a host flag, do
  not relax the static-file guard, do not put credentials in an API response.
  `core` has zero runtime dependencies. Playwright is imported in
  `packages/browser-runtime` and nowhere else.
- **No game-specific knowledge below the adapter layer.** If `core` or
  `browser-runtime` needs to know about Magic Campus, the abstraction is wrong.
- **Adapters depend on `BrowserSession`, never on a Playwright `Page`.** Add a
  primitive to the `BrowserSession` interface rather than reaching past it.
- **All Magic Campus DOM hooks live in `selectors.ts` and `hud.ts`** inside the
  adapter. Game UI changes should mean editing those two files.
- **`AccountSessionManager` must stay game-agnostic.** It talks to
  `GameAuthenticator`; anything game-specific belongs in the adapter.
- **One catalogue, not per-level branches.** `MAGIC_CAMPUS_HUD` is flat;
  whether a character can use an entry is resolved at run time from the live
  page. Never branch on character level.

## Non-negotiables

These are enforced in code; don't work around them.

- The game URL is configuration (`GAMEPILOT_GAME_URL` / `GAMEPILOT_GAME_CLIENT_URL`).
  Never hardcode it outside `.env` and test fixtures.
- Credentials come from `.env` or `accounts.json`, both gitignored. Never log,
  screenshot deliberately, or persist them. `Account` objects carry no secrets -
  keep it that way.
- Account ids become file names. They are validated against `[A-Za-z0-9._-]+`;
  do not loosen that.
- Session-state files hold the auth cookie: `.gamepilot/` is gitignored and the
  files are written `0600`.
- Any collected text (console, URLs, errors) goes through `redactSecrets` /
  `sanitizeText` before being stored. Use `createLogger`, not `console.log`.
- **No fixed screen coordinates anywhere.** Derive targets from live bounding
  rects at run time.
- **Never assume a rendering technology.** `contextType` comes from recorded
  `getContext()` calls; `unknown` is a valid answer and must stay reportable.
- Clicks go through `planClick` → `executeClick` with `confirmed: true` and a
  recorded `authorizedBy`. No loops, no retries, no plan reuse.
- Nothing probes or circumvents login, CAPTCHA, rate limits or anti-cheat.
  HTTP errors are observed passively.

## Task-writing rules

- **One action per `run()`. No inner loop.** Pacing belongs to the runner, so a
  broken selector cannot become a runaway.
- **Trust the game's own counters over local state.** Read the allowance and
  cooldown from the page; local quota is a second line of defence only.
- **Only report `performed` when the game confirms it.** If its counter did not
  move, the outcome is `failed` and no quota is consumed.
- **Overrides may only soften limits.** `resolveLimits` enforces this.
- **Route every click through `planElementClick` / `executeClick`.** Never call
  `session.click` with a raw coordinate from a task.

## Current scope boundary

Do **not** add, unless explicitly asked:

- quest execution, resource farming beyond the agreed utilities
- computer vision, sprite recognition, pixel-buffer reading
- AI decision-making
- a database or Redis

## Testing

Tests must never depend on the live game or a real account. Local HTML fixtures
in `tests/fixtures/` are served over HTTP by `tests/fixtures/server.ts`;
`portal-page.html` and `client-page.html` reproduce the markup observed on the
live site, including a stand-in login flow.

## Gotcha: `dataset.x` writes an attribute that selectors then match

`element.dataset.status = …` adds `data-status`, which `querySelector("[data-status]")`
will happily match - and if that element comes first in the DOM, the wrong node
gets the update. The status dot uses `data-state` for exactly this reason.

## Gotcha: `hidden` loses to an explicit `display`

Any rule setting `display: grid|flex|block` on an element beats the `[hidden]`
attribute. `styles.css` carries an explicit `[hidden] { display: none !important; }`;
do not remove it.

## Gotcha: every game window is a `.mc-win`

`dismissModals` will happily close the panel a task just opened, because the
pet-arena window is a `.mc-win` like the welcome dialog. Pass `keep` with the
panel's own class (`.pbt-win` for the arena). This surfaced as an intermittent
160-second test timeout, not an obvious failure.

## Gotcha: the opponent ladder scrolls

The arena lists ~50 teams in a scrolling box, so most challenge buttons are
off-screen and their coordinates fail the hit test. `readArenaPanel` reports
`inViewport`, and the task calls `scrollOpponentIntoView` before building a
click plan. The first live run was correctly *blocked* by this rather than
clicking blindly.

## Gotcha: panels have no rows

Labels/values and the opponent grid are flat lists of absolutely-positioned
cells. Rows are reconstructed by matching vertical position - never by
iterating `children`.

## Gotcha: CSS `pointer-events` is not inherited-and-final

A descendant that sets `pointer-events: auto` **is** clickable under a `none`
ancestor. This game relies on it: `#ui` and `#stage` are `none`, individual HUD
widgets opt back in. Do not "fix" `acceptsPointerEvents` into an ancestor walk -
that reports every HUD element unusable. Reachability is settled by the hit
test, not by the style chain.

## Gotcha: `__name is not defined`

esbuild-based loaders (tsx) rewrite named inner functions to `__name(fn, "fn")`.
Playwright ships page functions to the browser via `toString()`, so any
`session.evaluate` containing a named inner function throws
`ReferenceError: __name` without a shim. The runtime injects
`TOOLCHAIN_SHIM_SOURCE` as the first init script on every context. It is a raw
string, not TypeScript, because as TypeScript it would be rewritten by the very
transform it compensates for. Don't "clean it up" into a function.

## Key findings so far (see `docs/discovery-report.md`)

- Portal (`mafapthuat.lol`) is **DOM-only**; the client
  (`play.mafapthuat.lol`) is **WebGL2 via PixiJS v8** plus a **DOM UI layer**.
- **Two DOM UI roots, one populated at a time:** `#ui` holds pre-game screens,
  `#stage` holds the in-game HUD (83 addressable elements, incl.
  `.quest-tracker`, `.hud-red-btn`, `.mc-win` modals). Inspect both - use
  `adapter.inspectUiLayers()`, never just `#ui`.
- Prefer **selector-based interaction** over canvas coordinates. Only
  world-space interaction needs the canvas.
- Auth is the `mc.token` cookie on `.mafapthuat.lol`, so direct navigation to
  the client origin works within one context.
- A WebSocket runs at `wss://play.mafapthuat.lol/ws`.
- Test accounts: `namdongngac0` → Whitenass (Danh Y, LV1); `namdongngac3` →
  Redduss (Chiến Binh, LV70, has pet). Whitenass was created once with operator
  authorisation; **the shipped code does not create characters.**
- High-level UI differs only in *which* elements are populated - the selector
  skeleton is identical. See `docs/phase-2.md` for the measured comparison.

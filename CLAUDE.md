# GamePilot - working notes

Multi-game browser automation platform. **Phase 1 (discovery + runtime) and
Phase 2 (multi-account + HUD layer) are complete.** Read
`docs/architecture.md` before changing module boundaries, and `docs/phase-2.md`
for the current capability set.

## Commands

```bash
pnpm install      # installs deps + Chromium
pnpm test         # vitest: unit + Playwright integration (offline, no account)
pnpm typecheck    # tsc --noEmit, strict
pnpm accounts     # list the account registry (no browser)
pnpm status --accounts=all --dismiss-modals   # sign in N accounts, report HUD
pnpm hud --account=<id>                       # HUD catalogue availability
pnpm discover     # live discovery: portal -> client -> world view
pnpm click        # dry-run click planner (clicks nothing by default)
```

Run a single test file with `npx vitest run tests/unit/coordinates.test.ts`.

## Architecture rules

- **Dependency direction is one-way:** `core` → `browser-runtime` → {`accounts`, adapter} → app.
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

## Current scope boundary

Do **not** add, unless the phase is explicitly advanced:

- resource farming, quest execution, scheduling, gameplay actions of any kind
- computer vision, sprite recognition, pixel-buffer reading
- AI decision-making
- a database or Redis

## Testing

Tests must never depend on the live game or a real account. Local HTML fixtures
in `tests/fixtures/` are served over HTTP by `tests/fixtures/server.ts`;
`portal-page.html` and `client-page.html` reproduce the markup observed on the
live site, including a stand-in login flow.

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

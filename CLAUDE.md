# GamePilot - working notes

Multi-game browser automation platform. **Phases 1-4 complete**: discovery +
runtime; multi-account + HUD layer; unattended tasks (pet arena); local control
panel; daily dungeons; manor; Mạo Hiểm Bí Cảnh. Read `docs/architecture.md`
before changing module boundaries, `docs/phase-3.md` for the task layer,
`docs/phase-4.md` for the panel, `docs/phase-5.md` for dungeons,
`docs/phase-6.md` for the manor and `docs/phase-7.md` for the secret realm.

## Commands

```bash
pnpm install      # installs deps + Chromium
pnpm test         # fast suite, ~5s - run this routinely
pnpm test:all     # everything incl. slow game-flow tests (~8 min) - before a release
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
- **Shrinking a *revealed* window saves almost nothing.** It renders on the
  real GPU, so pixels are cheap and the cost is the game's JavaScript;
  measured 48% -> 45% of a core between 1600x900 and 800x450. Do not reach for
  `GAMEPILOT_REVEAL_SCALE` as a performance fix - the background settings
  below are where the CPU actually goes.
- **Background sessions run with WebGL off and at 0.25 render scale.** The
  canvas emulation is ~85% of the tool's CPU use, and no task needs the canvas
  - they all read DOM. Never apply `HEADLESS_ONLY_ARGS` to a revealed window,
  and do not lower `GAMEPILOT_BACKGROUND_SCALE` below 0.2: at 0.1 the client
  cannot enter the world.
- **Sessions sign in headless; a window only appears when asked for.** The
  orchestrator runs two browser processes and moves a session between them,
  because `headless` is fixed at launch. Stop running tasks before a move -
  they hold the old session reference.
- **Log entries carry `accountId` and `taskId`.** The UI buckets by account and
  filters by task; a log call about a task must pass its id or it lands in the
  account-wide view only.
- **The panel binds loopback only and has no auth.** Do not add a host flag, do
  not relax the static-file guard, do not put credentials in an API response.
- **Registry writes go through `FileAccountStore.add/remove`**, which validate
  exactly as the constructor does and persist with mode `0600`. A failed write
  rolls the in-memory change back - keep it that way.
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
  `session.click` with a raw coordinate from a task. Where Playwright's
  actionability check is unusable (tiny or overlapped game controls), a
  page-side click is acceptable for *navigation* only - any click that spends
  something must still hit-test first. See `clickThroughPage` vs
  `startAutoDungeon` in `dungeon.ts`.
- **Count the outcome, not the click.** Confirm from the game's own state that
  something happened before consuming quota.
- **Declare settings with `optionsSchema`**, don't special-case them in the
  panel: `{ choicesKey, limit? }` is enough for the tick list and an optional
  numeric cap.
- **Give the screen back with `release()`.** A task that leaves a game panel
  open between passes must implement it; the orchestrator calls it whenever
  the loop ends, including a stop or an error, so it must tolerate a session
  that is already gone. Without it, stopping the task leaves its window
  covering the game.
- **Say when you are done for the day.** Return `TaskProbe.exhausted` when
  nothing will become available before midnight; the loop then stops instead
  of polling until then, and the panel tags the task. A cooldown is not
  exhaustion - only use it when waiting cannot help.

## Current scope boundary

Do **not** add, unless explicitly asked:

- quest execution, resource farming beyond the agreed utilities
- computer vision, sprite recognition, pixel-buffer reading
- AI decision-making
- a database or Redis

## Testing

**`*.slow.test.ts` is excluded from `pnpm test`.** Those drive full game flows
through a real browser and take minutes; real use exercises the same paths
constantly, so they are run deliberately (`pnpm test:all`) rather than on every
change. Put a new test there only if it genuinely needs a long flow.

Tests must never depend on the live game or a real account. Local HTML fixtures
in `tests/fixtures/` are served over HTTP by `tests/fixtures/server.ts`;
`portal-page.html` and `client-page.html` reproduce the markup observed on the
live site, including a stand-in login flow.

## Gotcha: `dataset.x` writes an attribute that selectors then match

`element.dataset.status = …` adds `data-status`, which `querySelector("[data-status]")`
will happily match - and if that element comes first in the DOM, the wrong node
gets the update. The status dot uses `data-state` for exactly this reason.

## Gotcha: `:invalid` fires before the user types

A required input with no placeholder is `:invalid` the moment it renders, so
`:invalid:not(:placeholder-shown)` does not delay anything. Use `:user-invalid`.

## Gotcha: `hidden` loses to an explicit `display`

Any rule setting `display: grid|flex|block` on an element beats the `[hidden]`
attribute. `styles.css` carries an explicit `[hidden] { display: none !important; }`;
do not remove it.

## Gotcha: the activity strip's pages are per-account

`Mạo Hiểm Bí Cảnh` is in `.act-strip` at the top, not on the red utility strip,
and **which page it is on depends on the character** - measured on page 1 at
LV52 and page 2 at LV80, because the strip lists what is unlocked. Search it
every time with `.act-pg.down`, stopping when `.act-pgnum` repeats; never store
a page number. Its label is clipped to `Mạo Hiểm ...` on a narrow screen, so
match the full text of `.activity-label-text`, and match the whole phrase -
`Huy Chương Mạo Hiểm` shares a prefix. The board it opens is `.sth-root`, not
a `.mc-win`: a scan for game windows does not find it.

## Gotcha: the secret realm's auto can claim to run with nothing left

`running=true` with `Còn 0 lần` is a fault, not progress: the countdown cycles
forever and no dice are spent. Treat it as ready and stop-then-restart. An
*unreadable* count is not the same thing - restarting on that would kill a
healthy batch. And when a start is ignored, read `.sth-msg` before calling it
a failure: the board says when the character is held by a debuff, which is
`blocked` and a wait, not a bug.

## Gotcha: the secret realm only rolls while its board is open

Closing `.sth-root` stalls the auto - measured over 150 seconds, the countdown
restarted on reopen and no dice were spent. So the board stays open *while a
batch rolls*, and is closed on every other path: done for the day, waiting out
a refusal, nothing to do. It covers the screen, so holding it any longer
blocks every other task on that account.

## Gotcha: the manor crop is ripe the instant it is planted

"Thời gian sinh trưởng: 60 phút" is the *replant* timer, not a growth wait. A
sweep that harvests only what was already ripe leaves everything it just
planted standing in the ground, and the timer does not start until something
takes it. Harvest after planting, in the same pass.

## Gotcha: a scripted `.click()` is not a click to this game

Several controls listen for real pointer events and ignore `element.click()`
dispatched from `session.evaluate`. The NPC quest row is one: a scripted click
closes the dialog and opens no detail window, so the `Nhận → Xong` cycle never
starts and **no ticket is ever collected** - which is how the dungeon task
silently took nothing twice. The activity strip's icons behave the same way.
Use `session.clickSelector` (a real mouse event) for anything the game must
react to; keep page-side clicking for hit-testing a button that spends
something, where the DOM click follows a check the game also sees.

`tests/fixtures/dungeon-page.html` listens on `pointerdown` for exactly this
reason, so a regression fails offline instead of passing against a fixture
that is more forgiving than the game.

## Gotcha: the dungeon NPC goes silent when it has nothing to give

With no takeable quest left - every one at its daily cap or above the
character's level - the character walks to the NPC and the dialog never
opens. `travelToDungeonNpc` returns false, which reads like a travel failure
and is not: it is the game saying "nothing today". Report it that way, and
check the character's level against the board's `requiredLevel` first, or a
level-gated quest looks like one the task silently skipped.

Never explain an empty result with a guess. "có thể đã đủ hôm nay" was printed
whether the NPC was empty, the loop ran out of steps, or the dialog could not
be reopened - three different things, one reassuring sentence, and the
operator had no way to tell which.

## Gotcha: the NPC does not title its quests one way

Most read `Mở Nhiệm Vụ <dungeon>`, at least one reads `Mở Cửa <dungeon>`.
Stripping only the first prefix leaves `Mở Cửa Lục Tiên Cảnh` as the dungeon
name, which matches nothing on the board. `QUEST_PREFIXES` carries them all.

## Gotcha: quest marks are `!` AND `?`

`!` means a quest can be taken, `?` means it is taken and waiting to be handed
in. Both are actionable. Filtering on `!` alone skips every hand-in, which in
the dungeon task meant no ticket was ever collected.

## Gotcha: diagnosing around a live bug

The dungeon task was briefly built on "the game runs one dungeon at a time",
concluded from a start that failed while the quest code was broken and no
tickets existed. The game runs them concurrently. Before turning an observed
failure into a rule, check that nothing else in the path is already broken.

## Gotcha: not every dialog is a `.mc-win`

The dungeon cost confirmation is `.amount-dialog.confirm-dialog`, outside the
`#stage` window list. A scan for `.mc-win` misses it, and the button it covers
then looks like it simply does nothing.

## Gotcha: panels render after their window

`.auto-task` becomes visible before its cards have layout. Wait for a card's
button to have a real box, not just for the window.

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

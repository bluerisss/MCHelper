# Phase 2 - Multi-Account Sessions & HUD Interaction Layer

Status: **complete**. Verified against the live game on 2026-12-16 with two
operator-owned accounts (one level 1, one level 70).

Phase 2 does **not** implement farming or quest logic. It builds the layer
those will stand on: many accounts signed in at once, and a verifiable way to
address the game's UI.

## What changed and why

### 1. The level-dependent UI question, answered

The brief flagged that the interface changes for high-level characters. It
does - but not in the way that would have hurt. Comparing a level 1 and a
level 70 character on the same client:

| | `namdongngac0` (LV1) | `namdongngac3` (LV70) |
| --- | --- | --- |
| Character | Whitenass, Danh Y | Redduss, Chiến Binh |
| Map | Xuất Vân Thôn (map 1) | Điêu Linh Thôn (map 55) |
| Pet | none | Nấm Điện LV69 |
| `#stage` DOM nodes | 288 | 317 |
| Clickable elements | 65 | 73 |
| Activity strip | 8 entries, incl. *Báo danh nhận quà*, *Sưu Tập* | 12 entries, incl. *Ấn Thạch*, *Lò Luyện Thần Bí*, *Hắc Diệu Thạch Trận* |
| Travel button | "Bay" | "Xuống" |
| HUD catalogue usable | 26/38 | 28/38 |

**The selector skeleton is identical. What differs is which elements are
populated and visible.** So the design is one flat catalogue
(`MAGIC_CAMPUS_HUD`, 38 entries) plus run-time availability detection -
never a branch on level. A level check would have been wrong anyway: the LV70
account has *fewer* activity entries in some slots, because it has already
completed them.

### 2. Multi-account

One browser context per account, several at a time:

```text
PlaywrightBrowserRuntime
  ├── context(storageKey: "namdongngac0") → page → BrowserSession
  └── context(storageKey: "namdongngac3") → page → BrowserSession
```

Isolation is structural, not managed: separate contexts never share cookies,
storage or cache. `AccountSessionManager` adds the orchestration - bounded
concurrency, per-account status, and failure isolation so one bad password
does not abort a batch.

Sessions persist. After a first sign-in, each account's cookies are written to
`.gamepilot/state/<id>.json` with mode `0600`, and later runs resume without
touching the login form. Observed on the second run of `pnpm status`:
`resumed a saved session` for both accounts.

### 3. Selector-based interaction

Phase 1 established that the game's UI is DOM. Phase 2 makes that usable:

- `inspectUiElements(session, catalogue)` resolves every entry in one page
  round-trip, reporting existence, visibility, `pointer-events`, bounds, and
  **whether anything is covering it** (`elementFromPoint` at the centre).
- `planElementClick()` targets a catalogue entry rather than a coordinate, then
  hands off to the same Phase 1 safety chain: dry-run preview, explicit
  confirmation, recorded authoriser, single use.

A click on a HUD button is now verifiable before it happens, and it survives
viewport changes - a raw coordinate does neither.

> **A bug worth recording.** The first implementation walked up the DOM
> checking `pointer-events` on every ancestor, and reported 0/38 elements
> usable. That is not how CSS works: a descendant that sets
> `pointer-events: auto` *is* clickable under a `none` ancestor, which is
> exactly how this game composites its HUD over the canvas. Only the element's
> own computed value matters; reachability is settled by the hit test.

### 4. Modal dismissal

A welcome dialog (`.mc-win`, z-index 52) covers ~20% of the stage on entry and
swallows clicks. `dismissModals()` presses the client's own close button, is
bounded to five windows, and reports what it closed. It is a precondition for
interaction, not gameplay, and it only ever presses a close control.

### 5. A race that only appeared once sessions persisted

Once accounts resumed from saved cookies, runs became intermittently flaky:
one account would fail with `Login form not found on the portal.` after 16
seconds, then succeed on the next run.

The portal is a SPA. `#portal` exists in the initial HTML, but the account
card - the thing that says whether there is a session - renders later. The
adapter read the auth state in that window, saw neither a greeting nor a form,
concluded "anonymous", and then waited 15s for a login form that was never
coming, because the account *was* signed in.

Two fixes, both kept:

1. `openLogin()` waits for `form.pt-form, button:has-text("Đăng xuất")` - the
   card has rendered one way or the other before anything reads it.
2. `login()` re-checks the auth state before reporting a missing form, so a
   late render is reported as success rather than failure.

Covered by `tests/fixtures/portal-slow-page.html`, which renders its account
card after 700ms in either state.

## New commands

```bash
pnpm accounts                              # list the registry, no browser
pnpm login   --accounts=all                # verify credentials, persist sessions
pnpm status  --accounts=all --dismiss-modals   # sign in, enter world, report HUD
pnpm hud     --account=<id> --dismiss-modals   # full catalogue availability
```

Live output from `pnpm status --accounts=all --dismiss-modals`:

```text
Opening 2 account(s) with concurrency 3: namdongngac0, namdongngac3
[namdongngac0] ready
[namdongngac3] ready
[namdongngac0] closed window(s): Lợi ích
[namdongngac0] Whitenass LV1 @ Xuất Vân Thôn (17,123) pet=none auto=off windows=0
[namdongngac3] closed window(s): Lợi ích
[namdongngac3] Redduss LV70 @ Điêu Linh Thôn (33,110) pet=Nấm Điện auto=off windows=0
Done: 2 ready, 0 failed.
```

## Account registry

`accounts.json` at the workspace root, gitignored, mode `0600`:

```json
{ "accounts": [
  { "id": "main", "label": "Main", "server": "S1", "enabled": true,
    "username": "...", "password": "..." }
] }
```

`id` doubles as the storage-state file name, so it is validated against
`[A-Za-z0-9._-]+` - a path-traversal id is rejected at load time. The `Account`
type carries no credentials, so it is safe to log and serialise; the secret
half is only ever handed to an authenticator.

A `.env`-only setup still works: with no registry file, the single
`GAMEPILOT_ACCOUNT_*` pair becomes an account called `default`.

## Architecture additions

| Module | Role |
| --- | --- |
| `core/types/account.ts` | `Account`, `AccountStore`, `GameAuthenticator`, `AccountSession` |
| `core/types/ui.ts` | `UiElementInfo`, `UiElementSpec` |
| `packages/accounts` | `FileAccountStore`, `AccountSessionManager` |
| `browser-runtime/ui-inspector.ts` | catalogue resolution + availability |
| `browser-runtime/safe-click.ts` | `planElementClick` |
| `adapter/hud.ts` | `MAGIC_CAMPUS_HUD` catalogue, HUD types |
| `adapter/hud-reader.ts` | `readHud` - character, pet, location, quests, windows |

`GameAuthenticator` is the seam that keeps the session manager game-agnostic:
it knows how to open N contexts and track their state, and nothing about how
Magic Campus signs in. `MagicCampusAdapter` implements it.

## Tests

**205 passing**, all offline. Phase 2 added 70:

- `tests/unit/accounts.test.ts` (23) - registry parsing, id validation, selectors
- `tests/unit/session-manager.test.ts` (12) - concurrency ceiling, failure
  isolation, ordering, session reuse, persistence toggle. Fakes, no browser.
- `tests/integration/hud.test.ts` (26) - catalogue resolution, covered-element
  detection, HUD parsing, modal dismissal, element click safety
- `tests/integration/storage-state.test.ts` (9) - persistence, restore,
  cross-account isolation, `0600` mode, unsafe-key rejection

`tests/fixtures/hud-page.html` reproduces the live HUD markup, including the
`pointer-events` layering and a deliberately covered element.

## Still out of scope

Farming, quest execution, scheduling, and any decision-making. Phase 2 can
*reach* `action.auto`, `action.entrust` and `quest.tracker`; it does not press
them on its own.

## Open questions for Phase 3

1. **What does the built-in `Auto` do?** The game ships its own automation
   (`Auto`, `Ủy thác`). Establish what it covers before building a competitor.
2. **The quest tracker is hidden on both accounts.** `.quest-tracker` exists
   but is `0x0` - it presumably appears when a quest is actively tracked. The
   trigger is unknown.
3. **World clicks remain unexecuted.** Still unverified whether a canvas click
   moves, selects, or does nothing.
4. **Concurrency limits are unknown.** Two accounts at once worked. Whether the
   operator or the server is comfortable with more has not been established.

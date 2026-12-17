# Phase 3 - Unattended Tasks (pet arena)

Status: **complete** for the first task. Verified against the live game with
an operator-owned level 70 account.

Phase 3 adds the scheduling layer and the first utility built on it. The brief
was explicit that the game already ships most of its own automation, so this
is **not** a competing auto-battler - it is pacing and bookkeeping around the
things the game makes you click manually.

## What the game already does for us

Opening `Đấu pet` and reading the panel answered the design questions outright:

| Panel field | Observed | Consequence |
| --- | --- | --- |
| `Số lần khiêu chiến` | `1/20` | The game counts the daily allowance itself. |
| `T.gian chờ k.chiến` | `09:59` after a challenge | The cooldown is exactly **10 minutes**. |
| `Điểm hiện tại` | 506 → 509 after a loss | A loss still pays 3 points. |

So the requested "every 10 minutes, max 20 a day" is not a policy the tool
invents - it is the game's own rule, and the task reads it rather than
counting in parallel. The scheduler's quota is a second line of defence for
the cases where the panel cannot be read.

There is also no battle popup: a challenge resolves immediately and only the
panel and its log update. That makes the task a single click with a verifiable
before/after, which is the easiest shape to automate safely.

## Safety model

The task performs real gameplay actions, so the gates are deliberately layered:

1. **Local gate** (`gate()`) - checks the persisted daily count and the minimum
   interval *before* the page is touched, so a restart loop cannot spend a
   day's allowance in a minute.
2. **The game's own numbers** - if the panel reports a live cooldown or a spent
   allowance, that wins regardless of local state.
3. **Hit-tested click** - the challenge button is resolved from the live DOM
   and routed through `planElementClick` / `executeClick`, the same chain that
   guards every other click in the project. The plan is additionally rejected
   unless the point resolves to an element whose text is "Khiêu chiến".
4. **Counter confirmation** - the run is only reported as `performed` if the
   game's attempt counter actually advanced. Otherwise it is `failed`, and no
   quota is consumed.
5. **One action per invocation** - the task has no inner loop. Pacing is the
   runner's job, so a selector change cannot turn into a runaway.

Overrides may only make the automation gentler: `--daily-limit` can lower the
ceiling but never raise it, and `--interval` can lengthen the gap but never
shorten it (`resolveLimits`).

## Running it

```bash
# See what would happen, change nothing
pnpm farm --task=pet-arena --accounts=all --dry-run --passes=1

# Run until each account's 20 challenges are spent (Ctrl-C to stop cleanly)
pnpm farm --task=pet-arena --accounts=all

# Gentler: 5 a day, 15 minutes apart
pnpm farm --task=pet-arena --accounts=all --daily-limit=5 --interval=15
```

The loop sleeps until the *soonest* account is due rather than on a fixed
tick, so with a ten-minute cooldown it wakes roughly six times an hour. Ctrl-C
finishes the pass in flight, persists state and closes the browser.

### Opponent choice

`--strategy` picks the target; the default is `lowest-rank`.

| Strategy | Picks |
| --- | --- |
| `lowest-rank` (default) | Bottom of the ladder - steady points, chosen by the operator |
| `lowest-win-rate` | The weakest listed team |
| `highest-rank` | Top of the ladder |

A caveat worth keeping in mind: the listed percentage is that team's own
historical win rate, not a prediction about this match, so `lowest-win-rate`
is a weaker signal than it appears.

## Multi-account

The roster is capped at **10 simultaneous accounts** (`MAX_CONCURRENCY`).
Each account holds a live browser context for the whole run, so budget roughly
150-250 MB of Chromium per account. Asking for more logs a warning and clamps
rather than failing.

Currently verified with 2 real accounts; the manager is unit-tested at 10 and
at an over-request of 50.

## Architecture additions

| Module | Role |
| --- | --- |
| `core/types/task.ts` | `AutomationTask`, `TaskContext`, `TaskProbe`, `TaskResult`, `TaskState` |
| `packages/scheduler` | `FileTaskStateStore`, `gate`, `runTaskOnce`, `TaskLoop` |
| `adapter/pet-arena.ts` | Panel selectors, reader, opponent choice |
| `adapter/pet-arena-task.ts` | The `AutomationTask` implementation |
| `apps/cli/run-farm.ts` | `pnpm farm` |

`AutomationTask` is the seam: the scheduler knows about quotas, pacing and
persistence, and nothing about pets. A second utility is a new class
implementing the same interface, with no scheduler changes.

### Task state

`.gamepilot/tasks.json`, keyed by `<accountId>::<taskId>`:

```json
{ "entries": { "namdongngac3::pet-arena": {
  "day": "2026-12-16", "runsToday": 3,
  "lastRunAt": "2026-12-16T10:51:47.701Z", "lastOutcome": "performed" } } }
```

Counters are stamped with the local day and reset themselves when it rolls
over. Only a `performed` outcome consumes quota - a skip, a block or a failure
must not, or a flaky selector would silently eat the day's allowance.

## Four bugs worth recording

All four were found by running against the live game, and all four are now
covered by offline regression tests.

### 1. The panel has no rows

Labels and values are separate absolutely-positioned elements, and the opponent
grid is a flat list of cells with no row elements at all. Both are
reconstructed by matching vertical position. An early version iterated
`grid.children` and found two: a header and one element containing all fifty
opponents concatenated - which is why an exploratory challenge went to the
rank 1 team instead of the intended one.

### 2. `dismissModals` closed the panel it had just opened

Every game window is a `.mc-win`, including `Đấu pet`, so the modal sweep that
clears the welcome dialog also closed the arena. It now takes a `keep`
selector, and the task passes `.pbt-win`. This surfaced as an intermittent
160-second test timeout rather than an obvious failure.

### 3. The ladder scrolls, so most buttons are off-screen

With `lowest-rank`, the chosen row sits near the bottom of a scrolling list of
~50 teams, at y≈1357 in a 900px viewport. The first live run was **correctly
blocked** - `refused: the point resolves to "nothing", not a challenge button` -
because the hit test found nothing there. The safety layer did its job; the
task was wrong. `readArenaPanel` now reports `inViewport`, and
`scrollOpponentIntoView` brings the row on screen before a plan is built.

### 4. A blocked attempt imposed a ten-minute wait

Pacing was measured from `lastRunAt`, which every invocation updated. So the
blocked run above started the cooldown clock even though nothing had happened
in the game, costing ten minutes of the day's allowance for free. `TaskState`
now also carries `lastPerformedAt`, and the interval is measured from that.

### 5. The battle log lags the counter

Immediately after a challenge the log still shows the *previous* match, so the
first successful run reported `challenged [64]Thỏ ... - Khiêu chiến Acala thất
bại`: the right opponent, the wrong result. The task now diffs the log against
its pre-run state and quotes a line only if it is genuinely new.

## Tests

**278 passing**, all offline. Phase 3 added 69:

- `tests/unit/scheduler.test.ts` (34) - limit resolution (including that
  overrides cannot loosen them), the gate, day rollover, corrupt-state
  recovery, quota accounting per outcome, pacing measured only from performed
  runs, dry-run, loop termination and stop
- `tests/integration/pet-arena.test.ts` (33) - panel parsing, flat-grid row
  reconstruction, off-screen detection and scrolling, cooldown/allowance
  refusal, opponent strategies, one-click guarantee, counter confirmation,
  stale-log rejection

`tests/fixtures/arena-page.html` reproduces the panel, driveable through query
parameters (`?attempts=`, `?cooldown=`, `?limit=`) so every refusal path is
covered without touching the game.

## Verified live

```text
[namdongngac3] pet-arena: performed - challenged [64]Thỏ (rank 50, win rate 80%) (1/20 today)
[namdongngac3] pet-arena: skipped - too soon - 5m52s left of the 10m00s interval
[namdongngac0] pet-arena: skipped - would run now (ready - 1/20 used, 50 opponents listed)   # dry run
```

## Not done

- Only one task exists. The next utility is a new `AutomationTask`.
- The 10-account ceiling is tested with fakes, not 10 real logins; only 2 real
  accounts are configured.
- `namdongngac0` has no pet but its arena panel still reports ready. Whether a
  challenge from a petless character succeeds is untested - if it does not, the
  counter will not advance and the run is reported `failed` without consuming
  quota, which is the correct failure mode but not a verified one.
- Nothing watches for the game logging a session out mid-run; the loop would
  report failures rather than re-authenticate.

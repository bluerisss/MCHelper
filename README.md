# GamePilot

Modular, multi-game browser automation platform.

- **Phase 1 - complete:** game discovery and browser runtime.
- **Phase 2 - complete:** multi-account sessions and the HUD interaction layer.
- **Phase 3 - complete:** unattended tasks. First utility: pet arena.
- **Phase 4 - complete:** local control panel with a window per account.
- **Phase 5 - complete:** daily dungeons (`Phụ bản`), with per-account dungeon selection.
- **Phase 6 - complete:** manor (`Trang viên`) - harvest and replant every 90 minutes.
- **Phase 7 - complete:** `Mạo Hiểm Bí Cảnh` - drives the game's own auto-roll.

The game ships most of its own automation, so GamePilot handles the parts you
would otherwise click by hand - pacing, quotas and bookkeeping across accounts.

## Quick start

```bash
pnpm install                            # also installs the Chromium build Playwright needs
cp .env.example .env                    # then set GAMEPILOT_GAME_URL
cp accounts.example.json accounts.json  # then add the accounts you own
pnpm test                               # 298 tests in ~5s (fast suite)
pnpm ui                                 # control panel at http://127.0.0.1:4173
```

## Control panel

`pnpm ui` serves a local web UI.

**Đăng nhập** signs an account in *in the background* - no window appears, and
tasks run perfectly well without one. When you want to watch or take over,
**Hiện phiên** opens a window for that session, or raises it if one is already
open. **Ẩn phiên** sends it back to the background.

The window is the real session, not a stream, so you can click in it while a
task is running.

The panel lists **one row per account** with a chip per task
(`Đấu pet 7/20`), so many accounts stay scannable. Expanding a row shows its
tasks and **that account's own log**, which can be narrowed to a single task.

A task with nothing left to do today stops itself and is tagged
**xong hôm nay**; it becomes runnable again at midnight, or as soon as its
settings change.

Accounts can be added and removed from the panel; it writes `accounts.json`
directly (mode `0600`).

| Flag | Effect |
| --- | --- |
| `--port=4199` | Serve on a different port |
| `--no-display` | Never open windows (for a machine with no display) |
| `--strategy=<s>` | Default opponent choice for the pet arena |

The panel binds `127.0.0.1` only and has no authentication - do not expose the
port. See [`docs/phase-4.md`](docs/phase-4.md).

### Command line

Everything the panel does is also available as commands:

```bash
pnpm accounts                           # list the registry
pnpm status --accounts=all              # sign every account in and report its state
```

## Commands

### Accounts and sessions

| Command | What it does |
| --- | --- |
| `pnpm accounts` | Lists the configured account registry. Launches no browser. |
| `pnpm login --accounts=all` | Signs in the selected accounts and persists their sessions. |
| `pnpm status --accounts=all` | Signs in, enters the world, and reports each account's HUD state. |
| `pnpm status --accounts=a,b --concurrency=2` | Runs a named subset, two at a time. |
| `pnpm hud --account=<id>` | Resolves the full HUD catalogue and reports what is usable. |
| `--dismiss-modals` | Closes blocking dialogs after entering the world. |
| `--no-world` | Stops after sign-in. |

### Unattended tasks

| Command | What it does |
| --- | --- |
| `pnpm farm --task=pet-arena --accounts=all` | Runs pet-arena challenges until each account's daily allowance is spent. Ctrl-C stops cleanly. |
| `pnpm farm --task=pet-arena --dry-run --passes=1` | Reports what would happen, acting on nothing. |
| `--daily-limit=N` | Lowers the per-day ceiling (never raises it). |
| `--interval=<min>` | Lengthens the gap between runs (never shortens it). |
| `--strategy=<s>` | Opponent choice: `lowest-rank` (default), `lowest-win-rate`, `highest-rank`. |

The pet arena's rules come from the game itself: a 10-minute cooldown and 20
challenges a day, read off the panel rather than counted in parallel.

**Phụ bản hằng ngày** walks to the quest NPC in Tiên Lạp Thành, accepts the
quests for the dungeons you ticked, and runs them on auto-complete (3 per
dungeon per day). Tick the dungeons with the ⚙ button on the task row - the
list is read from your character's own game, so level-gated dungeons show as
unavailable. See [`docs/phase-5.md`](docs/phase-5.md).

**Trang viên** harvests ripe plots and replants them every 90 minutes. Crops
are read from the in-game shop (price, yield, growth time) and ticked with ⚙;
a "số ô tối đa mỗi lượt" field caps the spend. See
[`docs/phase-6.md`](docs/phase-6.md).

**Mạo hiểm bí cảnh** sets the game's own auto-roll to the largest batch the
dice allow (25/day) and then watches, forwarding what the game logs. Each roll
takes about two minutes, so a full day runs ~50 minutes - during which the
board stays open and other tasks on that account have to wait. See
[`docs/phase-7.md`](docs/phase-7.md).

### Discovery (Phase 1)

| Command | What it does |
| --- | --- |
| `pnpm discover` | Walks portal -> client entry -> world view, inspects each, writes screenshots, metadata and a Markdown report. |
| `pnpm discover --headed` | Same, with a visible browser window. |
| `pnpm discover --anonymous` | Ignores configured credentials - public surface only. |
| `pnpm discover --portal-only` | Stops at the portal; does not open the game client. |
| `pnpm discover --skip-world` | Stops at the client entry screen; does not enter the world. |
| `pnpm click` | **Dry run.** Plans a click, draws a crosshair where it would land, captures before/preview screenshots. Clicks nothing. |
| `pnpm click --x=800 --y=450` | Dry run at an explicit coordinate. |
| `pnpm click --enter-world` | Enters the world view first, then plans the click there. |
| `pnpm click --execute --authorized-by=<name>` | Performs exactly **one** click. Refuses without both flags. |
| `pnpm test` | Fast suite - 298 tests in about 5 seconds. |
| `pnpm test:all` | Everything, including the slow game-flow tests (~8 minutes). |
| `pnpm test:slow` | Only the slow ones. |
| `pnpm typecheck` | Strict TypeScript check across the workspace. |

Run `pnpm --filter @gamepilot/discovery exec tsx src/cli.ts help` for all flags.

## Output

```text
artifacts/
├── screenshots/   timestamped PNGs (viewport, full page, per-canvas)
├── metadata/      discovery.json + timestamped copies, click records
└── reports/       discovery-report.md
```

`artifacts/screenshots/` and `artifacts/metadata/` are gitignored: they can
contain account state.

## Layout

```text
apps/cli                            CLI: accounts, sessions, HUD, discovery, clicks
packages/core                       Game-agnostic contracts + pure helpers (zero deps)
packages/browser-runtime            Playwright runtime, canvas/UI inspectors, safe click
packages/accounts                   Account registry + multi-account session manager
packages/scheduler                  Task quotas, pacing and the unattended loop
packages/control                    Long-lived orchestrator: sessions + task loops
apps/server                         Control panel: HTTP + SSE + the web UI
packages/game-adapters/magic-campus Magic Campus adapter (discovery + HUD)
tests/                              Unit + integration tests, local HTML fixtures
docs/                               Architecture, findings, phase reports
```

## Multi-account

Accounts live in `accounts.json` (gitignored, mode `0600`):

```json
{ "accounts": [
  { "id": "main", "label": "Main", "server": "S1", "enabled": true,
    "username": "...", "password": "..." }
] }
```

Each account runs in its own browser context, so cookies and storage never
mix. After a first sign-in, its session is cached in
`.gamepilot/state/<id>.json` and later runs skip the login form.

Up to **10 accounts** run simultaneously. Background sessions run with WebGL
disabled and at quarter render scale - the game's canvas is never looked at,
and emulating a GPU for it was ~85% of the tool's CPU use. Three accounts cost
roughly 90% CPU and 760 MB; a window you reveal renders at full quality.

Tune with `GAMEPILOT_BACKGROUND_SCALE` (0.2-1, default 0.25).

A window opened with **Hiện phiên** uses half the configured viewport
(`GAMEPILOT_REVEAL_SCALE`, default 0.5, floored at 800x450). That is for the
screen space, not for speed: a visible window renders on the real GPU, and
measured it costs the same either way.

## Documentation

- [`docs/architecture.md`](docs/architecture.md) - module boundaries and the interfaces future phases build on.
- [`docs/discovery-report.md`](docs/discovery-report.md) - curated Phase 1 findings for Magic Campus.
- [`docs/phase-2.md`](docs/phase-2.md) - multi-account sessions and the HUD layer.
- [`docs/phase-3.md`](docs/phase-3.md) - unattended tasks and the pet-arena utility.
- [`docs/phase-4.md`](docs/phase-4.md) - the control panel.
- [`docs/phase-5.md`](docs/phase-5.md) - daily dungeons.
- [`docs/phase-6.md`](docs/phase-6.md) - the manor.
- [`docs/phase-7.md`](docs/phase-7.md) - Mạo Hiểm Bí Cảnh.
- [`artifacts/reports/discovery-report.md`](artifacts/reports/discovery-report.md) - machine-generated report from the latest run.

## Operating rules

These are enforced in code, not just documented:

- The game URL is configuration (`GAMEPILOT_GAME_URL`), never a literal in shared code.
- Credentials come from the environment only. They are never committed, logged, or written to artifacts.
- Console output, URLs and error text pass through `redactSecrets` before being stored.
- No access control, CAPTCHA, rate limit or anti-cheat mechanism is probed or circumvented.
- Only publicly observable DOM, CSSOM and browser APIs are read. No game memory, no hidden state.
- Clicks require an explicit validation pass, explicit confirmation, and a recorded authorizer. A plan can never fire twice.
- Account credentials never appear in an `Account` object, a log line, or an artifact. Session state files are written owner-only.
- Account ids are validated before use, because they become file names.
- Task overrides may only make automation gentler: a lower daily limit or a longer interval, never the reverse.
- A task performs one action per invocation and has no inner loop. Pacing is the runner's job.
- A run counts against quota only when the game's own counter confirms it happened.
- The control panel binds loopback only, refuses path traversal, and never puts credentials in a response.

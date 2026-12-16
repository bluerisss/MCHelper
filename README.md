# GamePilot

Modular, multi-game browser automation platform.

- **Phase 1 - complete:** game discovery and browser runtime.
- **Phase 2 - complete:** multi-account sessions and the HUD interaction layer.

It deliberately does **not** yet implement farming, quest automation,
scheduling, or any decision-making.

## Quick start

```bash
pnpm install                            # also installs the Chromium build Playwright needs
cp .env.example .env                    # then set GAMEPILOT_GAME_URL
cp accounts.example.json accounts.json  # then add the accounts you own
pnpm test                               # 205 tests, no network or game account required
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
| `pnpm test` | Full suite (unit + Playwright integration against local fixtures). |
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

## Documentation

- [`docs/architecture.md`](docs/architecture.md) - module boundaries and the interfaces future phases build on.
- [`docs/discovery-report.md`](docs/discovery-report.md) - curated Phase 1 findings for Magic Campus.
- [`docs/phase-2.md`](docs/phase-2.md) - multi-account sessions and the HUD layer.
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

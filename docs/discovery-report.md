# Magic Campus - Phase 1 Discovery Report

- **Target:** Magic Campus - `https://mafapthuat.lol/`
- **Discovery run:** 2026-12-16, headless Chromium 160, viewport 1600x900 @ DPR 1
- **Account used:** one operator-supplied account, explicitly authorised for this work
- **Views reached:** portal (anonymous), portal (authenticated), client entry screen, **in-game world view**
- **Machine-generated companion:** [`artifacts/reports/discovery-report.md`](../artifacts/reports/discovery-report.md)

This document is the curated reading of the run. Every claim is labelled:
**verified** (read directly from the live site), **observation** (seen, but
dependent on conditions), **assumption** (reasoned, not proven), **unknown**, or
**limitation**.

---

## 1. Verified facts

### 1.1 The game is two applications on two origins

| | Portal | Game client |
| --- | --- | --- |
| URL | `https://mafapthuat.lol/` | `https://play.mafapthuat.lol/` |
| Title | `Magic Campus` | `Magic Campus - Chơi game` |
| Build | Vite SPA, `#portal` root | Vite SPA, `#game` / `#stage-frame` / `#ui` roots |
| Rendering | **DOM only - zero canvas elements** | **One WebGL2 canvas + DOM UI layer** |
| Role | news, server list, login/registration, "Chơi ngay" | the playable client |

HTTP 200 on both, no redirects, served through Cloudflare in front of Caddy.

**The brief's "Canvas-based interaction (assumed)" is only half right.** The
portal has no canvas at all, and the client is a *hybrid*. Treating the whole
product as a canvas game would have been wrong.

### 1.2 Four distinct views exist, and all were reached

| # | View | Rendering | DOM UI root |
| --- | --- | --- | --- |
| 1 | Portal, anonymous | DOM | `#portal` |
| 2 | Portal, authenticated | DOM | `#portal` |
| 3 | Client entry (character select/create) | WebGL2 canvas + DOM | `#ui` |
| 4 | **World view** (Xuất Vân Thôn) | WebGL2 canvas + DOM | `#stage` |

A character (`Whitenass`, Danh Y, female) was created on S1 with explicit
operator authorisation, which unblocked view 4. That was a one-off setup action
run outside the Phase 1 codebase - the shipped code does not create characters.

### 1.3 The client renders with WebGL2 via PixiJS v8

- The single canvas is `#game > canvas`, 1600x900 backing store in a 1600x900
  CSS box, positioned at (0, 0) - it fills the viewport.
- Context type **`webgl2`**, established by recording the page's own
  `getContext()` call (evidence: `observed-getContext`, not a guess).
- The engine is **PixiJS v8**, confirmed two ways: the client emits
  `PixiJS Warning: [Assets] "loadParser" is deprecated…` to the console at
  runtime, and the public bundles are named
  `WebGLRenderer-*.js`, `RenderTargetSystem-*.js`, `getTexelRangeRects-*.js`,
  `browserAll-*.js`, `webworkerAll-*.js`, and `WebGLRenderer-WTFQ5jD6.js`
  contains the literal string `PixiJS` with 8.x version strings.
- There is no `PIXI` global; the bundle is an ES module, so engine detection by
  global-sniffing fails here and bundle/context evidence is what works.

### 1.4 The entire UI is real DOM, not drawn into the canvas

This is the most consequential finding for automation.

```text
#game        position:fixed  pointer-events:auto   → <canvas>  (WebGL2 stage, 1600x900)
#stage-frame position:fixed  pointer-events:none
  └ #stage                   pointer-events:none   → IN-GAME HUD lives here
#ui          position:fixed  pointer-events:none   → PRE-GAME SCREENS live here
```

**There are two DOM UI roots and only one is populated at a time.** At the
entry screen `#ui` holds the content and `#stage` is empty; once the world
loads, `#ui` is emptied and the HUD is built under `#stage`. Any tooling that
inspects only `#ui` sees nothing in-game - this cost a debugging cycle and is
now handled by `inspectUiLayers()`, which reports both.

**Entry screen (`#ui`):** genuine `<button>`, `<img>`, `<div>` and inline
`<svg>` with readable text (`Tạo nhân vật`, `Quay lại`, `Chọn nhân vật`),
authored in a fixed **900x570 virtual space** CSS-scaled to the viewport
(1.579x at 1600x900).

**World view (`#stage`): 83 addressable UI elements**, all DOM, with semantic
class names:

| Area | Selectors |
| --- | --- |
| Character/pet | `.hud-portrait.hud-self`, `.hud-portrait.hud-pet`, `.hud-buffbar` |
| Navigation | `.hud-minimap`, `.hud-sysbar`, `.hud-userbar`, `.phone-nav` |
| **Quests** | `.quest-tracker` |
| Activities | `.act-strip`, `.evt-chips`, `.mail-btn.unread`, `.team-bar` |
| Actions | `.hud-red-btn` ("Donate", "Chế tạo", "Luyện", "Sản xuất", **"Auto"**, "Ủy thác", "Trang Viên") |
| Chat | `.hud-chat`, `.hud-chat-bar`, `.hud-chat-send` |
| Modals | `.mc-win` (e.g. `.act-win`), z-index 52 |

Both roots are `pointer-events: none`, so clicks fall through to the canvas
**except** where a child element opts back in. This was verified by hit testing:

- At the entry screen, `elementFromPoint(800, 450)` → `div.cs-frame` (UI).
- In the world view, `elementFromPoint(700, 620)` → `<canvas>` (world ground).

The tooling reports which of the two a planned click would hit, before clicking.

### 1.5 Session handling

- Login is the portal's own form (`form.pt-form`, `input[name=username]`,
  `input[name=password]`, `button[type=submit]`). It succeeded with the supplied
  account; the portal then renders `Xin chào, <user>` and a `Đăng xuất` button.
- Authentication is carried by a single cookie **`mc.token`** on domain
  `.mafapthuat.lol`, `Secure`, `SameSite=Lax`, persistent.
- Because the cookie is set on the parent domain, **navigating directly to
  `play.mafapthuat.lol` in the same browser context works** - the "Chơi ngay"
  button's new tab is not required. The adapter uses direct navigation, which
  keeps one session == one tab.
- `localStorage` and `sessionStorage` are both empty on the client.

*(The cookie's value was never read, logged or stored. Note that `mc.token` is
**not** `HttpOnly`, so page JavaScript can read it - a reason to keep the
redaction layer in place rather than relax it.)*

### 1.6 Runtime health

- Zero uncaught page errors, zero failed network requests on either origin.
- Four console warnings on the client, all the same WebGL driver message:
  `GPU stall due to ReadPixels`. These come from headless Chromium's SwiftShader
  software rasteriser.
- A WebSocket is opened to **`wss://play.mafapthuat.lol/ws`** shortly after the
  client loads.
- In the world view the console carries 52 warnings: the same WebGL
  `ReadPixels` stall plus PixiJS asset-loader deprecation notices. Still zero
  uncaught errors and zero failed requests.
- Map tiles are plain images, e.g.
  `https://play.mafapthuat.lol/maps/xuat-van-thon/MAP_0_0.jpg`; sprites load
  from `/res/<hash>`.
- The game's own system chat reports: `Đã vào Xuất Vân Thôn (map 1, 2000x1500,
  11 NPC)` - the world is larger than the 1600x900 viewport, so a camera
  offset exists between screen and world coordinates.

---

## 2. Observations

- **`ReadPixels` is being called every frame or close to it.** In a PixiJS
  application that pattern usually indicates GPU-side hit testing (render a
  pick buffer, read back the pixel under the cursor). If that is what is
  happening, the stage responds to real pointer coordinates and synthetic
  mouse events at the right position should work - but this is inference from a
  driver warning, not something confirmed.
- **The game ships its own automation.** The HUD has an `Auto` button
  (`.hud-red-btn`) plus `Ủy thác` (delegate/entrust). Whatever Phase 2 builds
  should first establish what these already do - automating on top of built-in
  automation may be redundant or may conflict.
- **A welcome modal blocks the world on entry.** `div.mc-win.act-win` (z-index
  52) covers ~20% of the viewport immediately after entering. It must be
  dismissed before any world interaction is meaningful, and its presence is
  reported by the overlay scanner.
- **Overlay coverage differs sharply between views.** At the entry screen two
  elements cover 100% (`#game`, `div.cs-screen`) so every click lands on UI. In
  the world view `#game` still reports 100%, but it is the canvas itself - the
  HUD elements covering the edges are what actually intercept.
- **One server exists:** `S1 - Magic Campus`, opened 30/11/2026.
- The portal serves creature icons from `/sheets/creature/*.png` and the client
  loads texture atlases from `/res/<hash>` - assets are plain HTTP resources.
- No iframes anywhere on either origin.

---

## 3. Assumptions

These are reasoned positions, not verified facts. They are the first things to
re-check in Phase 2.

1. **The largest visible canvas is the game surface.** Currently trivially true
   (there is exactly one), but it is a geometric heuristic, not a statement from
   the game.
2. **The first successfully-requested context type is the rendering context.**
   Sound for a PixiJS app, but it is still an inference from a recorded call.
3. **Direct navigation to the client is equivalent to pressing "Chơi ngay".**
   Both reached the same loaded client in this run; a future build could add
   query parameters or a handoff token to that button.
4. **Observed layout generalises to other viewports.** Only 1600x900 @ DPR 1 was
   exercised. The UI's 900x570 design space makes a different scale factor
   likely, not a different structure - but that is unverified.
5. **Headless behaves like headed.** No headed run was performed. Games
   occasionally gate on WebGL capabilities that differ under SwiftShader.

---

## 4. Unknowns

- **How world clicks are interpreted.** A click on the canvas was *planned* and
  hit-tested, but never executed, so it is unverified whether a click moves the
  character, selects a target, or does nothing.
- **The screen-to-world coordinate transform.** The map is 2000x1500 against a
  1600x900 viewport, so a camera offset exists. Its value, and whether it is
  readable without touching game internals, is unknown.
- Whether resource nodes and quest objectives are canvas-drawn entities (needing
  coordinate interaction) or exposed through the DOM HUD (`.quest-tracker`
  suggests at least quests are partly DOM).
- What the built-in `Auto` / `Ủy thác` features actually automate.
- Content beyond the starting village: dungeons, other maps, the world map
  screen itself.
- What the `wss://play.mafapthuat.lol/ws` connection carries, how it is
  authenticated, and whether it heartbeats.
- Session lifetime of `mc.token`, and whether concurrent sessions for one
  account are permitted (directly relevant to the multi-account goal).
- Server-side rate limits, and the operator's own policy on what automation is
  acceptable on this deployment.
- Whether any anti-automation measure exists. None was seen, and **none was
  probed** - absence of evidence here is not evidence of absence.

---

## 5. Technical limitations

1. Discovery reads only publicly observable DOM, CSSOM and browser APIs. No game
   memory, no hidden state, no decrypted payloads.
2. Canvas context detection depends on instrumentation installed before page
   scripts run. A context created in a cross-origin frame, or before
   instrumentation, reports `unknown`.
3. Cross-origin iframes cannot be enumerated (none exist here, but the limit is
   structural).
4. Screenshots capture rendered output only. Nothing decodes sprites, reads
   pixel buffers, or performs computer vision - out of Phase 1 scope by design.
5. WebGL vendor/renderer reflect headless Chromium with SwiftShader and will
   differ on a GPU-backed headed run.
6. Overlay detection uses bounding boxes, not per-pixel hit testing, so a
   transparent or irregularly-shaped overlay may be over- or under-reported.
7. No access control, CAPTCHA, rate limit or anti-cheat mechanism was probed or
   circumvented at any point.

---

## 6. What this means for Phase 2

The hybrid architecture is good news, and it changes the plan:

- **Menu, dialog and button interaction should target DOM selectors**, not
  canvas coordinates. `<button>Tạo nhân vật</button>` is directly addressable,
  stable across viewport sizes, and verifiable before clicking. Coordinate
  clicking should be reserved for the WebGL stage where there is no alternative.
- **Hit-testing before every click is mandatory and already implemented.**
  `probeHitTarget` reports exactly which element sits under a coordinate, which
  is how the run above knew the screen centre was UI rather than world.
- **Multi-account is cookie-scoped**, so one browser context per account with a
  persisted `storageStateDir` is the natural shape. No token juggling needed.
- **The WebSocket is the real state channel.** Any future state tracking should
  consider observing it rather than polling the DOM - subject to the operator's
  agreement on what is acceptable.

### Revised plan

The original brief assumed canvas-coordinate automation. The evidence says
otherwise: **most of Phase 2 should be DOM automation**, with canvas coordinates
reserved for world-space interaction only.

1. **Map the HUD to a selector catalogue** (`.quest-tracker`, `.hud-red-btn`,
   `.mc-win` dialogs). This is where quest automation lives, and it needs no
   computer vision at all.
2. **Establish what a world click does** - one authorised `--execute` click on
   open ground, observed before/after. The tooling for exactly this already
   exists and refuses to repeat itself.
3. **Investigate the built-in `Auto` feature before building a competing one.**
4. **Add modal dismissal as a precondition** to any world interaction; the
   overlay scanner already detects the blocking modal.
5. **Only then** consider the screen-to-world transform, which is the one place
   where coordinate work is genuinely unavoidable.

### No longer blocked

The earlier blocker - no character on S1 - was resolved by creating `Whitenass`
with explicit operator authorisation. `pnpm discover` now reaches and captures
the world view end to end.

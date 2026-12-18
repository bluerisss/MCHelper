import {
  deriveRenderingTechnology,
  inspectCanvases,
  inspectUiElements,
  scanOverlays,
} from "@gamepilot/browser-runtime";
import type {
  AccountCredentials,
  AuthOutcome,
  BrowserSession,
  GameAuthenticator,
  GameSessionPreparer,
  GameStatusProvider,
  GameStatusSummary,
  Size,
  TaskChoice,
  TaskChoiceProvider,
  UiElementInfo,
  Credentials,
  GameAdapter,
  GameMetadata,
  GameObservation,
  LoadState,
  ScreenshotResult,
} from "@gamepilot/core";
import { MAGIC_CAMPUS_MARKERS, MAGIC_CAMPUS_SELECTORS } from "./selectors";
import { MAGIC_CAMPUS_HUD, type HudSnapshot } from "./hud";
import { readHud } from "./hud-reader";
import { readDungeonCatalogue } from "./dungeon";
import { closeCropShop, closeManor, openCropShop, openManor, readCrops, readManor } from "./manor";

export interface MagicCampusOptions {
  /** Portal entry URL, from configuration. */
  readonly portalUrl: string;
  /** Game client URL. Defaults to the portal origin when not configured. */
  readonly clientUrl?: string | null;
  /** How long to let the client settle after navigation, in ms. Default 8000. */
  readonly clientSettleMs?: number;
}

export type PortalAuthState = "anonymous" | "authenticated" | "unknown";

/**
 * Magic Campus composites an HTML UI over the WebGL stage. The UI is laid out
 * in a fixed virtual design space and CSS-scaled to the viewport, so its
 * elements are addressable by selector - no canvas coordinates needed for menus.
 */
export interface MagicCampusUiLayer {
  /** Selector of the layer root this describes. */
  readonly root: string;
  readonly present: boolean;
  /** Whether this layer currently holds any content. Only one layer is active at a time. */
  readonly populated: boolean;
  /** `pointer-events` on the layer root. `none` means clicks fall through to the canvas. */
  readonly rootPointerEvents: string;
  /** Class name of the active screen container, e.g. `cs-screen`. */
  readonly activeScreen: string | null;
  /** Logical size the UI is authored at, before the CSS scale is applied. */
  readonly designSize: Size | null;
  /** CSS scale factor applied to the design space. */
  readonly scale: number | null;
  /** Number of addressable `<button>`-like elements currently in the layer. */
  readonly interactiveElements: number;
}

export interface LoginResult {
  readonly success: boolean;
  readonly authState: PortalAuthState;
  /** Portal-reported message, if any. Never contains credentials. */
  readonly notice: string | null;
}

/**
 * Phase 1 adapter for Magic Campus.
 *
 * Scope is deliberately narrow: navigate, authenticate against an account the
 * operator owns, and describe what is observable. No farming, no quests, no
 * gameplay automation, and nothing that touches access controls.
 */
export class MagicCampusAdapter
  implements GameAdapter, GameAuthenticator, GameStatusProvider, GameSessionPreparer, TaskChoiceProvider
{
  public readonly metadata: GameMetadata;

  readonly #clientUrl: string;
  readonly #clientSettleMs: number;

  public constructor(options: MagicCampusOptions) {
    this.#clientUrl = options.clientUrl ?? options.portalUrl;
    this.#clientSettleMs = options.clientSettleMs ?? 8000;
    this.metadata = {
      id: "magic-campus",
      displayName: "Magic Campus",
      url: options.portalUrl,
      genre: "strategy / world-map",
      capabilities: ["discovery", "canvas-inspection", "dry-run-click", "authenticated-session"],
      requiresAuthentication: true,
    };
  }

  public get clientUrl(): string {
    return this.#clientUrl;
  }

  /** Opens the public portal and observes it. No credentials are used here. */
  public async open(session: BrowserSession): Promise<GameObservation> {
    await this.openLogin(session);
    return await this.observe(session);
  }

  /**
   * Signs in through the portal's own login form using credentials for an
   * account the operator owns.
   *
   * The password is handed directly to the browser and is never logged,
   * screenshotted intentionally, or written to artifacts. No CAPTCHA, rate
   * limit, or other access control is circumvented - if the form rejects the
   * attempt, that outcome is reported as-is.
   */
  public async login(session: BrowserSession, credentials: Credentials): Promise<LoginResult> {
    if ((await this.readAuthState(session)) === "authenticated") {
      return { success: true, authState: "authenticated", notice: null };
    }

    const { portal } = MAGIC_CAMPUS_SELECTORS;
    if (!(await session.waitForSelector(portal.loginForm, "visible", 15_000))) {
      // No form can also mean the portal finished rendering a signed-in card
      // after the first check. Re-read before calling it a failure.
      if ((await this.readAuthState(session)) === "authenticated") {
        return { success: true, authState: "authenticated", notice: null };
      }
      return { success: false, authState: "unknown", notice: "Login form not found on the portal." };
    }

    await session.fill(portal.usernameInput, credentials.username);
    await session.fill(portal.passwordInput, credentials.password);
    await session.clickSelector(portal.submitButton, { settleMs: 3500 });

    const authState = await this.readAuthState(session);
    const notice = await session.innerText(portal.notice);
    return {
      success: authState === "authenticated",
      authState,
      notice: notice === null || notice === "" ? null : notice,
    };
  }

  /** Reads the portal's own greeting to tell whether a session exists. */
  public async readAuthState(session: BrowserSession): Promise<PortalAuthState> {
    const text = await session.evaluate(() => document.body.innerText ?? "");
    if (text.includes(MAGIC_CAMPUS_MARKERS.greetingPrefix)) return "authenticated";
    if (text.includes("Tên tài khoản")) return "anonymous";
    return "unknown";
  }

  /**
   * Navigates to the game client. The portal's "Chơi ngay" button opens the
   * client in a new tab; navigating the same context directly reaches the same
   * entry point and keeps one session == one tab, which matters for the
   * multi-account work in a later phase.
   */
  public async openClient(session: BrowserSession): Promise<GameObservation> {
    await session.navigate(this.#clientUrl, "domcontentloaded");
    await session.waitForSelector(MAGIC_CAMPUS_SELECTORS.client.canvas, "attached", 20_000);
    await session.wait(this.#clientSettleMs);
    return await this.observe(session);
  }

  /**
   * Describes the HTML UI layers. Reads layout only - no game state, no memory.
   *
   * Both roots are inspected because the client moves its DOM between them:
   * `#ui` holds the pre-game screens, `#stage` holds the in-game HUD.
   */
  public async inspectUiLayers(session: BrowserSession): Promise<readonly MagicCampusUiLayer[]> {
    return await session.evaluate((selectors: readonly string[]): MagicCampusUiLayer[] =>
      selectors.map((selector) => {
        const root = document.querySelector(selector);
        if (root === null) {
          return {
            root: selector,
            present: false,
            populated: false,
            rootPointerEvents: "n/a",
            activeScreen: null,
            designSize: null,
            scale: null,
            interactiveElements: 0,
          };
        }

        const screen = root.firstElementChild;
        // Only a frame that actually lays out a screen counts. The in-game HUD
        // contains small decorative `*-frame` elements that would otherwise be
        // mistaken for a design-space container.
        const frame = [...root.querySelectorAll('[class*="-frame"]')].find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.width * rect.height >= window.innerWidth * window.innerHeight * 0.25;
        }) ?? null;

        let designSize: Size | null = null;
        let scale: number | null = null;
        if (frame !== null) {
          const style = getComputedStyle(frame);
          const width = Number.parseFloat(style.width);
          const height = Number.parseFloat(style.height);
          if (Number.isFinite(width) && Number.isFinite(height)) designSize = { width, height };
          const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
          scale = Number(matrix.a.toFixed(4));
        }

        return {
          root: selector,
          present: true,
          populated: root.children.length > 0,
          rootPointerEvents: getComputedStyle(root).pointerEvents,
          activeScreen: screen === null ? null : String(screen.className) || null,
          designSize,
          scale,
          interactiveElements: root.querySelectorAll(
            'button, [role="button"], input, a, [class*="btn"]',
          ).length,
        };
      }),
    [...MAGIC_CAMPUS_SELECTORS.client.uiLayers]);
  }

  /**
   * Enters the world view from the character-selection screen.
   *
   * This is navigation, not gameplay: it presses the client's own "enter"
   * button so the main view can be observed. It does nothing if no character
   * is available to enter with.
   */
  public async enterWorld(session: BrowserSession): Promise<GameObservation | null> {
    const { client } = MAGIC_CAMPUS_SELECTORS;
    if (!(await session.isVisible(client.enterGameButton))) return null;

    await session.clickSelector(client.enterGameButton, { settleMs: 2000 });
    await session.waitForSelector(client.hudMarkers, "visible", 30_000);
    await session.wait(this.#clientSettleMs);
    return await this.observe(session);
  }

  public async observe(session: BrowserSession): Promise<GameObservation> {
    const [title, viewport, inspection, overlays, uiLayers] = await Promise.all([
      session.title(),
      session.viewport(),
      inspectCanvases(session),
      scanOverlays(session),
      this.inspectUiLayers(session),
    ]);

    const notes: string[] = [];
    if (inspection.hasOpaqueFrames) notes.push("Page contains cross-origin iframes that cannot be inspected.");
    for (const canvas of inspection.canvases) {
      if (canvas.contextEvidence === "undetermined") {
        notes.push(
          `Canvas ${String(canvas.index)} context type undetermined - it had no observed getContext() call.`,
        );
      }
      if (canvas.hasCoordinateScaling) {
        notes.push(
          `Canvas ${String(canvas.index)} backing store (${String(canvas.width)}x${String(canvas.height)}) ` +
            `does not match its CSS box (${String(canvas.cssWidth)}x${String(canvas.cssHeight)}) at ` +
            `devicePixelRatio ${String(viewport.devicePixelRatio)}; clicks need coordinate scaling.`,
        );
      }
    }

    const gameArea = largestVisibleCanvasBounds(inspection.canvases) ?? (await this.#containerBounds(session));
    const loadState = await this.#classifyLoadState(session, inspection.canvases.length > 0);
    if (loadState === "blocked") notes.push("Client reports that a signed-in account is required to enter the game.");

    const activeLayer = uiLayers.find((layer) => layer.populated) ?? null;
    if (activeLayer !== null && inspection.canvases.length > 0) {
      notes.push(
        `Hybrid rendering: a canvas stage with an HTML UI layer (${activeLayer.root}) composited above it; ` +
          `${String(activeLayer.interactiveElements)} addressable UI element(s) currently in the DOM.`,
      );
      notes.push(
        `${activeLayer.root} root has pointer-events: ${activeLayer.rootPointerEvents}` +
          (activeLayer.rootPointerEvents === "none"
            ? " - clicks pass through to the canvas except where a UI element opts back in."
            : "."),
      );
    }
    if (activeLayer?.designSize != null && activeLayer.scale !== null) {
      notes.push(
        `UI is authored in a ${String(Math.round(activeLayer.designSize.width))}x` +
          `${String(Math.round(activeLayer.designSize.height))} virtual space, CSS-scaled by ` +
          `${activeLayer.scale.toFixed(3)} - UI coordinates must be derived from live bounding rects, never hardcoded.`,
      );
    }
    if (await session.isVisible(MAGIC_CAMPUS_SELECTORS.client.hudMarkers)) {
      notes.push(
        "In-game HUD is present and is entirely DOM: chat, minimap, portraits, buff bar, " +
          "quest tracker and action buttons all live under #stage as addressable elements.",
      );
    }
    const stage = await this.#readStageState(session);
    if (stage !== null) notes.push(stage);

    return {
      gameId: this.metadata.id,
      observedAt: new Date().toISOString(),
      url: session.url(),
      title,
      viewport,
      loadState,
      renderingTechnology:
        inspection.canvases.length === 0 ? "dom" : deriveRenderingTechnology(inspection.canvases),
      canvases: inspection.canvases,
      iframes: inspection.iframes,
      gameArea,
      overlays,
      diagnostics: session.diagnostics(),
      notes,
    };
  }

  public async captureViews(session: BrowserSession, prefix: string): Promise<readonly ScreenshotResult[]> {
    const shots: ScreenshotResult[] = [
      await session.screenshot({ name: `${prefix}-viewport`, kind: "viewport" }),
      await session.screenshot({ name: `${prefix}-full-page`, kind: "full-page" }),
    ];

    const { canvases } = await inspectCanvases(session);
    for (const canvas of canvases) {
      if (!canvas.visible) continue;
      try {
        shots.push(
          await session.screenshot({
            name: `${prefix}-canvas-${String(canvas.index)}`,
            kind: "element",
            selector: canvas.selector,
          }),
        );
      } catch {
        // A canvas can disappear mid-capture; a missing element shot is not fatal.
      }
    }
    return shots;
  }

  /** Classifies which client screen is showing, using the game's own visible text. */
  async #readStageState(session: BrowserSession): Promise<string | null> {
    const text = await session.evaluate(() => document.body.innerText ?? "");
    if (text.includes(MAGIC_CAMPUS_MARKERS.createCharacter)) {
      return "Client is on the character-creation screen; this account has no character on this server, so in-game views (world map, resources, quests) were not reachable.";
    }
    if (text.includes(MAGIC_CAMPUS_MARKERS.characterSelect)) {
      return "Client is on the character-selection screen.";
    }
    return null;
  }

  // --- GameAuthenticator -----------------------------------------------------

  /**
   * Opens the portal, which is where this game's sign-in form lives.
   *
   * Waits for the account card to actually render. The portal is a SPA, so
   * `#portal` exists long before it knows whether there is a session; reading
   * the auth state in that window reports "anonymous" for an account that is
   * in fact signed in, and the sign-in that follows then fails looking for a
   * form that was never going to appear.
   */
  public async openLogin(session: BrowserSession): Promise<void> {
    await session.navigate(this.metadata.url, "networkidle");
    await session.waitForSelector(MAGIC_CAMPUS_SELECTORS.portal.root, "attached", 15_000);
    await session.waitForSelector(MAGIC_CAMPUS_SELECTORS.portal.authSettled, "visible", 15_000);
  }

  public async isAuthenticated(session: BrowserSession): Promise<boolean> {
    return (await this.readAuthState(session)) === "authenticated";
  }

  public async authenticate(session: BrowserSession, credentials: AccountCredentials): Promise<AuthOutcome> {
    const result = await this.login(session, credentials);
    return { success: result.success, notice: result.notice, reusedSession: false };
  }

  // --- Phase 2: HUD ----------------------------------------------------------

  /**
   * Navigates all the way to the world view, skipping steps already done.
   * Safe to call on a session that is anywhere in the client flow.
   */
  public async ensureWorld(session: BrowserSession): Promise<boolean> {
    if (await session.isVisible(MAGIC_CAMPUS_SELECTORS.client.hudMarkers)) return true;
    if (!session.url().startsWith(this.#clientUrl)) await this.openClient(session);
    const world = await this.enterWorld(session);
    return world !== null;
  }

  /**
   * `GameSessionPreparer`: for Magic Campus, "ready" means standing in the
   * world with the HUD up.
   */
  public async ensureReady(session: BrowserSession): Promise<boolean> {
    return await this.ensureWorld(session);
  }

  /**
   * `TaskChoiceProvider`: what the operator can tick for a task.
   *
   * Read from the live game rather than hardcoded, because the dungeon list
   * depends on the character - a level 1 and a level 70 account see different
   * rows.
   */
  public async listTaskChoices(session: BrowserSession, taskId: string): Promise<readonly TaskChoice[]> {
    if (taskId === "manor") return await this.#listCrops(session);
    if (taskId !== "daily-dungeon") return [];
    if (!(await this.ensureWorld(session))) return [];
    await this.dismissModals(session);

    const level = (await readHud(session)).character?.level ?? null;
    const catalogue = await readDungeonCatalogue(session);

    return catalogue.map((dungeon) => {
      const tooLow =
        level !== null && dungeon.requiredLevel !== null && level < dungeon.requiredLevel;
      const parts: string[] = [];
      if (dungeon.requiredLevel !== null) parts.push(`Cấp ${String(dungeon.requiredLevel)}`);
      if (dungeon.map !== null) parts.push(dungeon.map);
      if (!dungeon.hasAutoCard) parts.push("không auto được");
      else if (!dungeon.onQuestBoard) parts.push("chỉ có ở bảng auto");

      return {
        value: dungeon.name,
        label: dungeon.name,
        detail: parts.join(" · ") || null,
        // A dungeon with no auto card cannot be run by this task at all.
        available: dungeon.hasAutoCard && !tooLow,
      };
    });
  }

  /**
   * Crops the manor shop offers.
   *
   * The shop only opens onto a free plot - it is "what shall I plant here" -
   * so with every plot busy the list is genuinely unavailable rather than
   * empty, and that is reported as such.
   */
  async #listCrops(session: BrowserSession): Promise<readonly TaskChoice[]> {
    if (!(await this.ensureWorld(session))) return [];
    await this.dismissModals(session, { keep: ".es-win" });
    if (!(await openManor(session))) return [];

    const state = await readManor(session);
    const free = state.plots.filter((plot) => plot.state === "empty").length;
    if (free === 0) {
      await closeManor(session);
      return [];
    }

    const opened = await openCropShop(session);
    const crops = opened ? await readCrops(session) : [];
    await closeCropShop(session);
    await closeManor(session);

    return crops.map((crop) => {
      const parts: string[] = [];
      if (crop.price !== null) parts.push(`${crop.price.toLocaleString("vi-VN")} bạc`);
      if (crop.yield !== null) parts.push(`thu ${String(crop.yield)}`);
      if (crop.growthMinutes !== null) parts.push(`${String(crop.growthMinutes)}p`);
      if (crop.rare) parts.push("hiếm");
      return {
        value: crop.name,
        label: crop.name,
        detail: parts.join(" · ") || null,
        available: true,
      };
    });
  }

  public async readHud(session: BrowserSession): Promise<HudSnapshot> {
    return await readHud(session);
  }

  /** Compact status for a control UI, derived from the HUD. */
  public async summarise(session: BrowserSession): Promise<GameStatusSummary> {
    const hud = await readHud(session);
    const extra: Record<string, string> = {};
    if (hud.pet !== null) extra["Pet"] = `${hud.pet.name} LV${String(hud.pet.level ?? "?")}`;
    if (hud.location?.x != null) extra["Toạ độ"] = `${String(hud.location.x)}, ${String(hud.location.y ?? "?")}`;
    if (hud.character?.vipLevel != null) extra["VIP"] = String(hud.character.vipLevel);
    if (hud.autoState !== "unknown") extra["Auto trong game"] = hud.autoState === "on" ? "bật" : "tắt";
    if (hud.onlineCount !== null) extra["Online"] = String(hud.onlineCount);

    return {
      inWorld: hud.inWorld,
      characterName: hud.character?.name ?? null,
      level: hud.character?.level ?? null,
      location: hud.location?.map ?? null,
      extra,
      openWindows: hud.openWindows.map((window) => window.title),
    };
  }

  /** Resolves the HUD catalogue against the live page. */
  public async inspectHud(session: BrowserSession): Promise<readonly UiElementInfo[]> {
    return await inspectUiElements(session, MAGIC_CAMPUS_HUD);
  }

  /**
   * Closes open modal windows by pressing the client's own close button.
   *
   * This is a precondition for world interaction, not gameplay: a welcome or
   * event dialog covers the stage on entry and swallows clicks. It is bounded
   * and it only ever presses a close control.
   *
   * `keep` excludes windows a caller is deliberately using - every game panel
   * is a `.mc-win`, so without it this would cheerfully close the panel the
   * caller just opened and then reopen it on the next pass.
   */
  public async dismissModals(
    session: BrowserSession,
    options: { readonly maxWindows?: number; readonly keep?: string } = {},
  ): Promise<readonly string[]> {
    const { modalWindow, modalClose, modalTitle } = MAGIC_CAMPUS_SELECTORS.client;
    const keep = options.keep;
    const scope = keep === undefined ? modalWindow : `${modalWindow}:not(${keep})`;
    const dismissed: string[] = [];

    for (let attempt = 0; attempt < (options.maxWindows ?? 5); attempt += 1) {
      const closeSelector = `${scope} ${modalClose}`;
      if (!(await session.isVisible(closeSelector))) break;
      const title = (await session.innerText(`${scope} ${modalTitle}`)) ?? "(untitled)";
      await session.clickSelector(closeSelector, { settleMs: 800 });
      dismissed.push(title.replace(/\s+/g, " ").slice(0, 60));
    }
    return dismissed;
  }

  async #containerBounds(session: BrowserSession): Promise<GameObservation["gameArea"]> {
    for (const selector of [
      MAGIC_CAMPUS_SELECTORS.client.stageFrame,
      MAGIC_CAMPUS_SELECTORS.client.gameRoot,
      MAGIC_CAMPUS_SELECTORS.portal.root,
    ]) {
      const bounds = await session.elementBounds(selector);
      if (bounds !== null && bounds.width > 0 && bounds.height > 0) return bounds;
    }
    return null;
  }

  async #classifyLoadState(session: BrowserSession, hasCanvas: boolean): Promise<LoadState> {
    const text = await session.evaluate(() => document.body.innerText ?? "");
    if (text.includes(MAGIC_CAMPUS_MARKERS.loginRequired)) return "blocked";

    const errors = session.diagnostics().pageErrors;
    if (hasCanvas) return "ready";
    if (errors.length > 0 && text.trim().length === 0) return "error";
    if (text.trim().length === 0) return "loading";
    return "ready";
  }
}

const largestVisibleCanvasBounds = (
  canvases: GameObservation["canvases"],
): GameObservation["gameArea"] => {
  let best: GameObservation["gameArea"] = null;
  let bestArea = 0;
  for (const canvas of canvases) {
    if (!canvas.visible) continue;
    const area = canvas.bounds.width * canvas.bounds.height;
    if (area > bestArea) {
      bestArea = area;
      best = canvas.bounds;
    }
  }
  return best;
};

/**
 * Every DOM hook for Magic Campus lives here, so a UI change in the game means
 * editing one file instead of hunting through logic.
 *
 * Verified against the live site on 2026-12-16. Selectors are the game's own
 * public markup; none of them touch anti-cheat or access-control machinery.
 */
export const MAGIC_CAMPUS_SELECTORS = {
  portal: {
    root: "#portal",
    header: "header.pt-header",
    loginForm: "form.pt-form",
    usernameInput: 'form.pt-form input[name="username"]',
    passwordInput: 'form.pt-form input[name="password"]',
    submitButton: 'form.pt-form button[type="submit"]',
    loginTab: "button.pt-tab",
    notice: ".pt-notice",
    /** The account card switches to a greeting once a session exists. */
    accountCard: "section.pt-card",
    logoutButton: 'button:has-text("Đăng xuất"), a:has-text("Đăng xuất")',
    playButton: 'button:has-text("Chơi ngay"), a:has-text("Chơi ngay")',
    serverList: ".pt-servers",
    /**
     * Either of these means the portal SPA has finished rendering its account
     * card: the sign-in form (anonymous) or the sign-out button (signed in).
     * Reading the auth state before one of them exists is a race.
     */
    authSettled: 'form.pt-form, button:has-text("Đăng xuất")',
  },
  client: {
    /** Container holding the rendering surface. */
    gameRoot: "#game",
    stageFrame: "#stage-frame",
    /**
     * DOM overlay layers. Magic Campus renders its UI as HTML above the canvas,
     * but uses *two* roots: `#ui` carries pre-game screens (character select and
     * creation), while `#stage` carries the in-game HUD. Only one is populated
     * at a time, so both must be inspected.
     */
    uiLayer: "#ui",
    stageLayer: "#stage",
    uiLayers: ["#ui", "#stage"],
    canvas: "#game canvas, #stage-frame canvas, canvas",
    enterGameButton: 'button:has-text("Vào game"), [class*="btn"]:has-text("Vào game")',
    /** Elements that only exist once the world view is running. */
    hudMarkers: "#stage .hud-userbar, #stage .hud-minimap, #stage .quest-tracker",
    modalWindow: "#stage .mc-win",
    modalClose: ".mc-close",
    modalTitle: ".mc-title",
  },
} as const;

/** Text markers used to classify portal/client state without reading game memory. */
export const MAGIC_CAMPUS_MARKERS = {
  greetingPrefix: "Xin chào",
  loginRequired: "Đăng nhập hoặc đăng ký để vào game",
  characterSelect: "Chọn nhân vật",
  createCharacter: "Tạo nhân vật",
  enterGame: "Vào game",
} as const;

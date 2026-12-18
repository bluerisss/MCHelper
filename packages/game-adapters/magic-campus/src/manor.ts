import type { BrowserSession } from "@gamepilot/core";

/**
 * The manor (`Trang viên Pháp Thuật`).
 *
 * Unlike the dungeon board this opens in place - no travel - and the whole
 * state is readable from the DOM: each plot carries `data-slot`, a `title`
 * describing its state, and `data-until` for when it can be replanted.
 *
 * Verified against the live client on 2026-12-18.
 */
export const MANOR_SELECTORS = {
  openButton: '#stage .hud-fun .hud-red-btn',
  openButtonText: "Trang Viên",
  window: "#stage .mc-win.es-win",
  close: "#stage .mc-win.es-win .mc-close",
  modeButton: "#stage .mc-win.es-win .es-ibtn",
  farm: "#stage .mc-win.es-win .es-farm",
  ground: ".es-ground",
  stamina: "#stage .mc-win.es-win .es-toggle",
  level: "#stage .mc-win.es-win .es-line",

  shopWindow: "#stage .mc-win.es-shop-win",
  shopSlot: "#stage .mc-win.es-shop-win .es-shopslot",
  shopSlotName: ".es-sname",
  shopSlotPrice: ".es-sprice",
  shopNote: "#stage .mc-win.es-shop-win .es-shop-note",
  shopClose: "#stage .mc-win.es-shop-win .mc-close",
} as const;

export const MANOR_MODE = { plant: "Nuôi trồng", harvest: "Thu hoạch" } as const;

/** What a plot can be, as the game paints it. */
export type PlotState =
  | "empty"      // bare soil, ready to plant
  | "growing"    // planted, not yet ripe
  | "ripe"       // ready to harvest right now
  | "cooling"    // harvested; waiting out the replant timer
  | "locked";    // not unlocked on this account

export interface ManorPlot {
  /** The game's own slot number, 1-based. */
  readonly slot: number;
  readonly state: PlotState;
  /** What is planted, when the tooltip names it. */
  readonly cropName: string | null;
  /** Epoch ms when this plot can be replanted; null when not cooling. */
  readonly readyAt: number | null;
  /** The plot's tooltip, verbatim - the clearest description the game gives. */
  readonly tooltip: string;
}

export interface ManorCrop {
  readonly name: string;
  /** Price in silver, parsed from "Giá: 10000 bạc". */
  readonly price: number | null;
  /** Units harvested, from "sẽ nhận 100 vật phẩm". */
  readonly yield: number | null;
  /** Growth time in minutes, from "Thời gian sinh trưởng: 60 phút". */
  readonly growthMinutes: number | null;
  /** The game styles rarer crops differently. */
  readonly rare: boolean;
  readonly tooltip: string;
}

export interface ManorState {
  readonly open: boolean;
  readonly plots: readonly ManorPlot[];
  /** Action points, used for stealing from other players - not for own plots. */
  readonly stamina: { readonly current: number; readonly max: number } | null;
  readonly manorLevel: number | null;
}

const parseNumber = (text: string | undefined): number | null => {
  if (text === undefined) return null;
  const digits = text.replace(/[^\d]/g, "");
  return digits === "" ? null : Number.parseInt(digits, 10);
};

/** Opens the manor window. It appears in place, so no travel is involved. */
export const openManor = async (session: BrowserSession): Promise<boolean> => {
  if (await session.isVisible(MANOR_SELECTORS.window)) return true;
  const clicked = await session.evaluate((args: { button: string; label: string }) => {
    const match = [...document.querySelectorAll(args.button)].find((element) =>
      (element.textContent ?? "").includes(args.label),
    );
    if (match === undefined) return false;
    (match as HTMLElement).click();
    return true;
  }, { button: MANOR_SELECTORS.openButton, label: MANOR_SELECTORS.openButtonText });
  if (!clicked) return false;

  if (!(await session.waitForSelector(MANOR_SELECTORS.window, "visible", 20_000))) return false;
  // The scene paints its plots a beat after the window itself.
  return await session.waitForSelector(MANOR_SELECTORS.farm, "attached", 10_000);
};

export const closeManor = async (session: BrowserSession): Promise<void> => {
  await session.evaluate((selector: string) => {
    const element = document.querySelector(selector);
    if (element !== null && element.getBoundingClientRect().width > 0) (element as HTMLElement).click();
  }, MANOR_SELECTORS.close);
  await session.wait(600);
};

export const readManor = async (session: BrowserSession): Promise<ManorState> =>
  session.evaluate((args: typeof MANOR_SELECTORS): ManorState => {
    if (document.querySelector(args.window) === null) {
      return { open: false, plots: [], stamina: null, manorLevel: null };
    }

    const plots = [...document.querySelectorAll(args.farm)].map((farm): ManorPlot => {
      const tooltip = (farm.getAttribute("title") ?? farm.getAttribute("data-tip") ?? "").trim();
      const groundClass = farm.querySelector(args.ground)?.className ?? "";
      const until = Number.parseInt(farm.getAttribute("data-until") ?? "", 10);
      const hasSprite = farm.querySelector(".es-sprite") !== null;

      // The classes are the reliable signal; the tooltip is for the operator.
      const state: PlotState = groundClass.includes("locked")
        ? "locked"
        : farm.className.includes("ripe")
          ? "ripe"
          : groundClass.includes("frozen")
            ? "cooling"
            : hasSprite
              ? "growing"
              : "empty";

      const cropMatch = /^(.+?)(?:\n|$)/.exec(tooltip);
      const named = state === "empty" || state === "locked" ? null : (cropMatch?.[1] ?? null);

      return {
        slot: Number.parseInt(farm.getAttribute("data-slot") ?? "0", 10),
        state,
        cropName: named,
        readyAt: Number.isFinite(until) ? until : null,
        tooltip,
      };
    });

    const staminaText = (document.querySelector(args.stamina)?.textContent ?? "").trim();
    const staminaMatch = /(\d+)\s*\/\s*(\d+)/.exec(staminaText);
    const levelText = [...document.querySelectorAll(args.level)]
      .map((element) => (element.textContent ?? "").trim())
      .find((text) => text.includes("Cấp độ"));
    const levelMatch = levelText === undefined ? null : /(\d+)/.exec(levelText);

    return {
      open: true,
      plots,
      stamina:
        staminaMatch === null
          ? null
          : {
              current: Number.parseInt(staminaMatch[1] ?? "0", 10),
              max: Number.parseInt(staminaMatch[2] ?? "0", 10),
            },
      manorLevel: levelMatch === null ? null : Number.parseInt(levelMatch[1] ?? "0", 10),
    };
  }, MANOR_SELECTORS);

/** Switches the manor between planting and harvesting mode. */
export const setManorMode = async (
  session: BrowserSession,
  mode: (typeof MANOR_MODE)[keyof typeof MANOR_MODE],
): Promise<boolean> => {
  const switched = await session.evaluate((args: { button: string; label: string }) => {
    const match = [...document.querySelectorAll(args.button)].find((element) =>
      (element.textContent ?? "").includes(args.label),
    );
    if (match === undefined) return false;
    if (!match.className.includes("sel")) (match as HTMLElement).click();
    return true;
  }, { button: MANOR_SELECTORS.modeButton, label: mode });
  if (switched) await session.wait(700);
  return switched;
};

/**
 * Reads the crop shop.
 *
 * Opening it needs a free plot - the shop is "what shall I plant *here*" - so
 * this reports an empty list rather than an error when every plot is busy.
 */
export const readCrops = async (session: BrowserSession): Promise<readonly ManorCrop[]> => {
  if (!(await session.isVisible(MANOR_SELECTORS.shopWindow))) return [];
  return await session.evaluate((args: typeof MANOR_SELECTORS): ManorCrop[] =>
    [...document.querySelectorAll(args.shopSlot)].map((slot): ManorCrop => {
      const nameEl = slot.querySelector(args.shopSlotName);
      const tooltip = (slot.getAttribute("title") ?? "").trim();
      const yieldMatch = /nhận\s+(\d+)\s+vật phẩm/i.exec(tooltip);
      const growthMatch = /sinh trưởng:\s*(\d+)\s*phút/i.exec(tooltip);
      const priceText = (slot.querySelector(args.shopSlotPrice)?.textContent ?? "").trim();
      const priceDigits = priceText.replace(/[^\d]/g, "");

      return {
        name: (nameEl?.textContent ?? "").trim(),
        price: priceDigits === "" ? null : Number.parseInt(priceDigits, 10),
        yield: yieldMatch === null ? null : Number.parseInt(yieldMatch[1] ?? "", 10),
        growthMinutes: growthMatch === null ? null : Number.parseInt(growthMatch[1] ?? "", 10),
        rare: (nameEl?.className ?? "").includes("rare"),
        tooltip,
      };
    }),
  MANOR_SELECTORS);
};

/** Opens the shop by entering planting mode. Needs a plantable plot. */
export const openCropShop = async (session: BrowserSession): Promise<boolean> => {
  if (await session.isVisible(MANOR_SELECTORS.shopWindow)) return true;
  if (!(await setManorMode(session, MANOR_MODE.plant))) return false;
  return await session.waitForSelector(MANOR_SELECTORS.shopWindow, "visible", 10_000);
};

export const closeCropShop = async (session: BrowserSession): Promise<void> => {
  await session.evaluate((selector: string) => {
    const element = document.querySelector(selector);
    if (element !== null && element.getBoundingClientRect().width > 0) (element as HTMLElement).click();
  }, MANOR_SELECTORS.shopClose);
  await session.wait(500);
};

export interface PlantOutcome {
  readonly planted: boolean;
  /** Slot the game said it was planting into, read from the shop's note. */
  readonly slot: number | null;
  readonly reason: string;
}

/**
 * Plants one crop into whichever plot the game has queued up.
 *
 * The plot is the game's choice, not ours: entering planting mode targets the
 * next free plot and says so in the shop note ("…trồng vào ô đất 3"). Picking
 * a crop plants it there and closes the shop.
 */
export const plantCrop = async (session: BrowserSession, cropName: string): Promise<PlantOutcome> => {
  if (!(await openCropShop(session))) {
    return { planted: false, slot: null, reason: "không mở được shop trang viên" };
  }

  const note = (await session.innerText(MANOR_SELECTORS.shopNote)) ?? "";
  const slot = parseNumber(/ô đất\s*(\d+)/.exec(note)?.[1]);

  const clicked = await session.evaluate((args: { slot: string; name: string; target: string }) => {
    const match = [...document.querySelectorAll(args.slot)].find(
      (element) => (element.querySelector(args.name)?.textContent ?? "").trim() === args.target,
    );
    if (match === undefined) return false;
    (match as HTMLElement).click();
    return true;
  }, { slot: MANOR_SELECTORS.shopSlot, name: MANOR_SELECTORS.shopSlotName, target: cropName });

  if (!clicked) {
    await closeCropShop(session);
    return { planted: false, slot, reason: `shop không có "${cropName}"` };
  }

  await session.wait(2000);
  // The shop closes itself on success; if it is still up, nothing happened.
  const stillOpen = await session.isVisible(MANOR_SELECTORS.shopWindow);
  if (stillOpen) {
    await closeCropShop(session);
    return { planted: false, slot, reason: "shop không đóng - có thể thiếu bạc" };
  }
  return { planted: true, slot, reason: `đã trồng vào ô ${String(slot ?? 0)}` };
};

/** Harvests one ripe plot by its slot number. */
export const harvestPlot = async (session: BrowserSession, slot: number): Promise<boolean> => {
  if (!(await setManorMode(session, MANOR_MODE.harvest))) return false;
  const clicked = await session.evaluate((args: { farm: string; slot: string }) => {
    const match = [...document.querySelectorAll(args.farm)].find(
      (element) => element.getAttribute("data-slot") === args.slot,
    );
    if (match === undefined || !match.className.includes("ripe")) return false;
    (match as HTMLElement).click();
    return true;
  }, { farm: MANOR_SELECTORS.farm, slot: String(slot) });
  if (clicked) await session.wait(1800);
  return clicked;
};

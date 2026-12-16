import type { BrowserSession } from "@gamepilot/core";
import type { HudSnapshot } from "./hud";

/**
 * Reads the in-game HUD from the DOM.
 *
 * Everything here comes from rendered text and class names the client puts in
 * the page itself. Nothing reads game memory, decodes network traffic or
 * touches engine internals - if the player cannot see it on screen, this does
 * not report it.
 */
export const readHud = async (session: BrowserSession): Promise<HudSnapshot> => {
  const raw = await session.evaluate((): Omit<HudSnapshot, "readAt"> => {
    const text = (selector: string): string =>
      (document.querySelector(selector)?.textContent ?? "").trim().replace(/\s+/g, " ");

    const visible = (element: Element | null): boolean => {
      if (element === null) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const toInt = (value: string): number | null => {
      const match = /-?\d+/.exec(value);
      return match === null ? null : Number.parseInt(match[0], 10);
    };

    const stage = document.getElementById("stage");
    const inWorld = stage !== null && stage.querySelector(".hud-self") !== null;
    if (!inWorld) {
      return {
        inWorld: false,
        character: null,
        pet: null,
        location: null,
        onlineCount: null,
        autoState: "unknown",
        openWindows: [],
        questEntries: [],
        actionLabels: [],
        activityLabels: [],
        skillSlotCount: 0,
        recentChat: [],
      };
    }

    // --- character ---
    const nameText = text("#stage .hud-self .hud-name");
    const badge = document.querySelector("#stage .hud-self .hud-vip-badge");
    const vipMatch = badge === null ? null : /level-(\d+)/.exec(String(badge.className));
    const character =
      nameText === ""
        ? null
        : {
            name: nameText,
            level: toInt(text("#stage .hud-self .hud-lv")),
            vipLevel: vipMatch === null ? null : Number.parseInt(vipMatch[1] ?? "", 10),
            levelUpAvailable: visible(document.querySelector("#stage .hud-self .hud-up")),
          };

    // --- pet (only when the character has one) ---
    const petPanel = document.querySelector("#stage .hud-pet");
    const petName = text("#stage .hud-pet .hud-name");
    const pet =
      visible(petPanel) && petName !== ""
        ? { name: petName, level: toInt(text("#stage .hud-pet .hud-lv")) }
        : null;

    // --- location strips: "<Map name> <x>,<y>" then network, then online ---
    const strips = [...document.querySelectorAll("#stage .hud-minimap .hud-strip-text")].map((element) =>
      (element.textContent ?? "").trim().replace(/\s+/g, " "),
    );
    let location: HudSnapshot["location"] = null;
    const locationStrip = strips[0];
    if (locationStrip !== undefined && locationStrip !== "") {
      const coords = /^(.*?)\s+(-?\d+)\s*,\s*(-?\d+)$/.exec(locationStrip);
      location =
        coords === null
          ? { map: locationStrip, x: null, y: null }
          : {
              map: (coords[1] ?? "").trim(),
              x: Number.parseInt(coords[2] ?? "", 10),
              y: Number.parseInt(coords[3] ?? "", 10),
            };
    }
    const onlineStrip = strips.find((strip) => strip.includes("Online")) ?? "";
    const onlineCount = toInt(onlineStrip);

    // --- the game's own auto toggle ---
    const autoLabel = text("#stage .hud-userbar .hud-auto").toLowerCase();
    const autoState: HudSnapshot["autoState"] = autoLabel.includes("tắt")
      ? "off"
      : autoLabel.includes("bật") || autoLabel.includes("on")
        ? "on"
        : "unknown";

    // --- open modal windows ---
    const openWindows = [...document.querySelectorAll("#stage .mc-win")]
      .filter((element) => visible(element))
      .map((element) => ({
        title: (element.querySelector(".mc-title")?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60),
        closable: element.querySelector(".mc-close") !== null,
      }));

    // --- quests ---
    const questTracker = document.querySelector("#stage .quest-tracker");
    const questEntries = visible(questTracker)
      ? [...(questTracker?.querySelectorAll(".qt-list > *") ?? [])]
          .map((entry) => (entry.textContent ?? "").trim().replace(/\s+/g, " "))
          .filter((entry) => entry !== "")
      : [];

    // --- action + activity labels ---
    const actionLabels = [...document.querySelectorAll("#stage .hud-fun .hud-red-btn")]
      .map((element) => (element.textContent ?? "").trim().replace(/\s+/g, " "))
      .filter((label) => label !== "");
    const activityLabels = [...document.querySelectorAll("#stage .act-strip .activity-label")]
      .map((element) => (element.textContent ?? "").trim().replace(/\s+/g, " "))
      .filter((label) => label !== "");

    const skillSlotCount = document.querySelectorAll("#stage .hud-skillbar .hud-slots > *").length;

    const recentChat = [...document.querySelectorAll("#stage .hud-chat .hud-chat-line, #stage .hud-chat p")]
      .map((line) => (line.textContent ?? "").trim().replace(/\s+/g, " "))
      .filter((line) => line !== "")
      .slice(-8);

    return {
      inWorld,
      character,
      pet,
      location,
      onlineCount,
      autoState,
      openWindows,
      questEntries,
      actionLabels,
      activityLabels,
      skillSlotCount,
      recentChat,
    };
  });

  return { readAt: new Date().toISOString(), ...raw };
};

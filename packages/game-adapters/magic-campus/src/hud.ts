import type { UiElementSpec } from "@gamepilot/core";

/**
 * Catalogue of in-game HUD elements, keyed by stable names.
 *
 * One flat catalogue covers every character level. What differs between a
 * level 1 and a level 70 account is not the selectors but which entries are
 * populated and visible, so availability is resolved at run time against the
 * live page rather than branched on here.
 *
 * Verified against the live client on 2026-12-16 with a level 1 and a level 70
 * character.
 */
export const MAGIC_CAMPUS_HUD: readonly UiElementSpec[] = [
  // --- Character panel -------------------------------------------------------
  { key: "self.panel", selector: "#stage .hud-self" },
  { key: "self.name", selector: "#stage .hud-self .hud-name" },
  { key: "self.level", selector: "#stage .hud-self .hud-lv" },
  { key: "self.hp", selector: "#stage .hud-self .hud-bar-hp" },
  { key: "self.mp", selector: "#stage .hud-self .hud-bar-mp" },
  { key: "self.exp", selector: "#stage .hud-self .hud-bar-exp" },
  { key: "self.vipBadge", selector: "#stage .hud-self .hud-vip-badge" },
  { key: "self.levelUp", selector: "#stage .hud-self .hud-up" },

  // --- Pet (absent until the character owns one) -----------------------------
  { key: "pet.panel", selector: "#stage .hud-pet" },
  { key: "pet.name", selector: "#stage .hud-pet .hud-name" },
  { key: "pet.level", selector: "#stage .hud-pet .hud-lv" },

  // --- Location and status strips -------------------------------------------
  { key: "status.location", selector: "#stage .hud-minimap .hud-strip-text" },
  { key: "minimap.panel", selector: "#stage .hud-minimap" },

  // --- Skill bar and the game's own auto toggle ------------------------------
  { key: "skillbar.panel", selector: "#stage .hud-skillbar" },
  { key: "skillbar.slots", selector: "#stage .hud-skillbar .hud-slots" },
  { key: "auto.toggle", selector: "#stage .hud-userbar .hud-auto" },

  // --- Action buttons (right-hand cluster) -----------------------------------
  { key: "action.donate", selector: "#stage .hud-fun .hud-red-btn", textContains: "Donate" },
  { key: "action.craft", selector: "#stage .hud-fun .hud-red-btn", textContains: "Chế tạo" },
  { key: "action.refine", selector: "#stage .hud-fun .hud-red-btn", textContains: "Luyện" },
  { key: "action.produce", selector: "#stage .hud-fun .hud-red-btn", textContains: "Sản xuất" },
  { key: "action.auto", selector: "#stage .hud-fun .hud-red-btn", textContains: "Auto" },
  { key: "action.entrust", selector: "#stage .hud-fun .hud-red-btn", textContains: "Ủy thác" },
  { key: "action.manor", selector: "#stage .hud-fun .hud-red-btn", textContains: "Trang Viên" },
  { key: "action.petArena", selector: "#stage .hud-fun .hud-red-btn", textContains: "Đấu Pet" },

  // --- Quests ----------------------------------------------------------------
  { key: "quest.tracker", selector: "#stage .quest-tracker" },
  { key: "quest.list", selector: "#stage .quest-tracker .qt-list" },
  { key: "quest.fold", selector: "#stage .quest-tracker .qt-fold" },
  { key: "quest.close", selector: "#stage .quest-tracker .qt-close" },

  // --- Activities, mail, system ---------------------------------------------
  { key: "activity.strip", selector: "#stage .act-strip" },
  { key: "mail.button", selector: "#stage .mail-btn" },
  { key: "sysbar.panel", selector: "#stage .hud-sysbar" },

  // --- Chat ------------------------------------------------------------------
  { key: "chat.panel", selector: "#stage .hud-chat" },
  { key: "chat.input", selector: "#stage .hud-chat-bar input" },
  { key: "chat.send", selector: "#stage .hud-chat-send" },
  { key: "chat.channel", selector: "#stage .hud-chat-channel" },

  // --- Modal windows ---------------------------------------------------------
  { key: "window.any", selector: "#stage .mc-win" },
  { key: "window.close", selector: "#stage .mc-win .mc-close" },
  { key: "window.title", selector: "#stage .mc-win .mc-title" },
];

export interface CharacterState {
  readonly name: string;
  readonly level: number | null;
  /** VIP tier parsed from the badge's `level-N` class, when present. */
  readonly vipLevel: number | null;
  readonly levelUpAvailable: boolean;
}

export interface PetState {
  readonly name: string;
  readonly level: number | null;
}

export interface LocationState {
  readonly map: string;
  readonly x: number | null;
  readonly y: number | null;
}

export interface OpenWindow {
  readonly title: string;
  readonly closable: boolean;
}

export interface HudSnapshot {
  readonly readAt: string;
  readonly inWorld: boolean;
  readonly character: CharacterState | null;
  readonly pet: PetState | null;
  readonly location: LocationState | null;
  readonly onlineCount: number | null;
  /** The game's own auto-battle toggle, read from its label. */
  readonly autoState: "on" | "off" | "unknown";
  readonly openWindows: readonly OpenWindow[];
  readonly questEntries: readonly string[];
  /** Labels of the right-hand action buttons that are actually present. */
  readonly actionLabels: readonly string[];
  /** Labels in the activity strip. These grow as the character unlocks content. */
  readonly activityLabels: readonly string[];
  readonly skillSlotCount: number;
  /** Most recent system/chat lines, newest last. Useful for map-change events. */
  readonly recentChat: readonly string[];
}

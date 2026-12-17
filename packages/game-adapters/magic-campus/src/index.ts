export { MagicCampusAdapter } from "./adapter";
export type { LoginResult, MagicCampusOptions, PortalAuthState } from "./adapter";
export { MAGIC_CAMPUS_MARKERS, MAGIC_CAMPUS_SELECTORS } from "./selectors";
export { MAGIC_CAMPUS_HUD } from "./hud";
export type { CharacterState, HudSnapshot, LocationState, OpenWindow, PetState } from "./hud";
export { readHud } from "./hud-reader";
export {
  PET_ARENA_SELECTORS,
  chooseOpponent,
  closeArenaPanel,
  openArenaPanel,
  readArenaPanel,
  scrollOpponentIntoView,
} from "./pet-arena";
export type { ArenaOpponent, ArenaPanelState, OpponentStrategy } from "./pet-arena";
export { PetArenaTask } from "./pet-arena-task";
export type { PetArenaTaskOptions } from "./pet-arena-task";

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
export {
  DUNGEON_SELECTORS,
  closeAutoDungeonPanel,
  collectFinished,
  CONFIRM_YES,
  TICKETS_PER_DUNGEON,
  closeDungeonBoard,
  declineCost,
  leaveNpc,
  npcOffersQuest,
  readDungeonCatalogue,
  sameDungeon,
  stepNpcQuest,
  openAutoDungeonPanel,
  openDungeonBoard,
  readAutoDungeonPanel,
  readDungeonTable,
  readNpcQuests,
  startAutoDungeon,
  travelToDungeonNpc,
} from "./dungeon";
export type {
  AutoDungeonCard,
  CardState,
  AutoDungeonPanel,
  DungeonEntry,
  DungeonInfo,
  NpcQuest,
  NpcQuestState,
  StartOutcome,
} from "./dungeon";
export { DailyDungeonTask, RUNS_PER_DUNGEON_PER_DAY, readSelection } from "./dungeon-task";
export type { DailyDungeonTaskOptions, DungeonSelection } from "./dungeon-task";
export {
  MANOR_MODE,
  MANOR_SELECTORS,
  closeCropShop,
  closeManor,
  harvestPlot,
  openCropShop,
  openManor,
  plantCrop,
  readCrops,
  readManor,
  setManorMode,
} from "./manor";
export type { ManorCrop, ManorPlot, ManorState, PlantOutcome, PlotState } from "./manor";
export { ManorTask, readManorSelection } from "./manor-task";
export type { ManorSelection, ManorTaskOptions } from "./manor-task";
export {
  DAILY_ROLLS,
  SECRET_REALM_LABEL,
  SECRET_REALM_SELECTORS,
  closeSecretRealm,
  openAutoDialog,
  openSecretRealm,
  noticeWaitMs,
  readAutoDialog,
  readNotice,
  readSecretRealm,
  setAutoCount,
  startAuto,
  stopAuto,
} from "./secret-realm";
export type { AutoDialogState, SecretRealmState, StartOutcome as SecretRealmStartOutcome } from "./secret-realm";
export { SecretRealmTask } from "./secret-realm-task";
export type { SecretRealmTaskOptions } from "./secret-realm-task";

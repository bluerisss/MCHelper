export type * from "./types/geometry";
export type * from "./types/diagnostics";
export type * from "./types/canvas";
export type * from "./types/browser";
export type * from "./types/game";
export type * from "./types/account";
export type * from "./types/ui";
export type * from "./types/task";

export { emptyDiagnostics } from "./types/diagnostics";
export { redactSecrets, redactUrl, sanitizeText, truncate } from "./redact";
export {
  canvasPixelToViewport,
  isPointInRect,
  rectCenter,
  relativeToAbsolute,
  validateTargetPoint,
  validateViewportPoint,
  viewportToCanvasPixel,
} from "./coordinates";
export type { CoordinateRejection, ValidationResult } from "./coordinates";
export {
  ConfigError,
  findWorkspaceRoot,
  loadConfig,
  loadDotEnv,
  parseDotEnv,
  resolveFromWorkspace,
} from "./config";
export type { Credentials, GamePilotConfig } from "./config";
export {
  artifactLayout,
  ensureArtifactDirs,
  fileTimestamp,
  screenshotFileName,
  slugify,
  writeJson,
} from "./artifacts";
export type { ArtifactLayout } from "./artifacts";
export { createLogger } from "./logger";
export type { Logger, LogLevel } from "./logger";

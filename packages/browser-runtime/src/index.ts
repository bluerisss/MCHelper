export {
  BrowserRuntimeError,
  DEFAULT_RUNTIME_OPTIONS,
  HEADLESS_ONLY_ARGS,
  LEAN_CHROMIUM_ARGS,
  PlaywrightBrowserRuntime,
  withRuntime,
} from "./playwright-runtime";
export { PlaywrightSession } from "./playwright-session";
export { canvasInstrumentationScript, TOOLCHAIN_SHIM_SOURCE } from "./instrumentation";
export { deriveRenderingTechnology, inspectCanvases } from "./canvas-inspector";
export type { CanvasInspection, CanvasInspectionOptions } from "./canvas-inspector";
export { probeEnvironment } from "./environment";
export { scanOverlays } from "./overlays";
export { availableKeys, byKey, inspectUiElements } from "./ui-inspector";
export type { OverlayScanOptions } from "./overlays";
export {
  capturePageSignature,
  ClickSafetyError,
  diffSignatures,
  executeClick,
  planClick,
  planElementClick,
  probeHitTarget,
  resetConsumedPlans,
} from "./safe-click";
export type {
  ClickConfirmation,
  ClickOutcome,
  ClickPlan,
  ClickPlanRequest,
  HitTarget,
  PageSignature,
} from "./safe-click";

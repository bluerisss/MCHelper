import {
  rectCenter,
  validateTargetPoint,
  validateViewportPoint,
  type BoundingRect,
  type BrowserSession,
  type Point,
  type ScreenshotResult,
  type UiElementInfo,
  type ValidationResult,
  type ViewportInfo,
} from "@gamepilot/core";

export interface PageSignature {
  readonly url: string;
  readonly title: string;
  readonly elementCount: number;
  readonly textLength: number;
  /** Hash of the visible text, so same-length content changes are still caught. */
  readonly textHash: string;
  readonly canvasCount: number;
  readonly visibleDialogCount: number;
}

/** What the browser says would actually receive the click. */
export interface HitTarget {
  readonly tagName: string;
  readonly id: string | null;
  readonly className: string | null;
  readonly isCanvas: boolean;
  readonly textSample: string;
  readonly bounds: BoundingRect;
}

export interface ClickPlanRequest {
  readonly point: Point;
  /** Used in screenshot file names. */
  readonly label: string;
  /** When given, the point must also fall inside this rectangle. */
  readonly target?: BoundingRect;
  /** Milliseconds to wait after a confirmed click before re-observing. Default 1500. */
  readonly settleMs?: number;
}

export interface ClickPlan {
  readonly id: string;
  readonly point: Point;
  readonly label: string;
  readonly viewport: ViewportInfo;
  readonly validation: ValidationResult;
  readonly allowed: boolean;
  /**
   * Result of `document.elementFromPoint` at the intended coordinate. This is
   * the difference between "clicking the game" and "clicking a modal that
   * happens to be on top of it".
   */
  readonly hitTarget: HitTarget | null;
  /** Screenshot of the page before any interaction. */
  readonly before: ScreenshotResult;
  /** Screenshot with a non-interactive crosshair drawn at the intended point. */
  readonly preview: ScreenshotResult;
  readonly signatureBefore: PageSignature;
  readonly createdAt: string;
}

export interface ClickOutcome {
  readonly planId: string;
  readonly executedAt: string;
  readonly point: Point;
  readonly after: ScreenshotResult;
  readonly signatureAfter: PageSignature;
  readonly changes: readonly string[];
  readonly changed: boolean;
}

export class ClickSafetyError extends Error {
  public override readonly name = "ClickSafetyError";
}

/** Plans consumed by `executeClick`, so no plan can ever fire twice. */
const consumedPlans = new Set<string>();

const MARKER_ID = "__gamepilot_click_marker__";

/**
 * Builds a click plan: validates the coordinate, captures the "before" state,
 * and renders a dry-run preview of exactly where the click would land.
 *
 * This never clicks. `executeClick` does, and only with explicit confirmation.
 */
export const planClick = async (session: BrowserSession, request: ClickPlanRequest): Promise<ClickPlan> => {
  const viewport = await session.viewport();
  const validation =
    request.target !== undefined
      ? validateTargetPoint(request.point, viewport, request.target)
      : validateViewportPoint(request.point, viewport);

  const hitTarget = await probeHitTarget(session, request.point);
  const before = await session.screenshot({ name: `${request.label}-before`, kind: "viewport" });
  const signatureBefore = await capturePageSignature(session);

  await drawMarker(session, request.point);
  const preview = await session.screenshot({ name: `${request.label}-dryrun`, kind: "viewport" });
  await removeMarker(session);

  return {
    id: `${request.label}-${Date.now().toString(36)}`,
    point: request.point,
    label: request.label,
    viewport,
    validation,
    allowed: validation.ok,
    hitTarget,
    before,
    preview,
    signatureBefore,
    createdAt: new Date().toISOString(),
  };
};

export interface ClickConfirmation {
  /** Must be literally `true`. A plan is inert until a human sets this. */
  readonly confirmed: boolean;
  /** Free-text record of who/what authorized this single click. */
  readonly authorizedBy: string;
}

/**
 * Executes exactly one click for a previously built plan.
 *
 * Refuses when: the plan failed validation, confirmation is missing, or the
 * plan was already used. There is no retry and no loop by design - Phase 1 does
 * not automate gameplay.
 */
export const executeClick = async (
  session: BrowserSession,
  plan: ClickPlan,
  confirmation: ClickConfirmation,
  settleMs = 1500,
): Promise<ClickOutcome> => {
  if (!plan.allowed) {
    const reason = plan.validation.ok ? "unknown" : plan.validation.message;
    throw new ClickSafetyError(`Refusing to click: plan "${plan.id}" failed validation (${reason}).`);
  }
  if (confirmation.confirmed !== true) {
    throw new ClickSafetyError(`Refusing to click: plan "${plan.id}" was not explicitly confirmed.`);
  }
  if (confirmation.authorizedBy.trim() === "") {
    throw new ClickSafetyError(`Refusing to click: plan "${plan.id}" has no recorded authorization.`);
  }
  if (consumedPlans.has(plan.id)) {
    throw new ClickSafetyError(`Refusing to click: plan "${plan.id}" was already executed. Build a new plan.`);
  }
  consumedPlans.add(plan.id);

  await session.click(plan.point, { settleMs });
  const after = await session.screenshot({ name: `${plan.label}-after`, kind: "viewport" });
  const signatureAfter = await capturePageSignature(session);
  const changes = diffSignatures(plan.signatureBefore, signatureAfter);

  return {
    planId: plan.id,
    executedAt: new Date().toISOString(),
    point: plan.point,
    after,
    signatureAfter,
    changes,
    changed: changes.length > 0,
  };
};

/**
 * Asks the page which element sits at a coordinate. Pure hit testing - it reads
 * no game state and dispatches no events.
 */
export const probeHitTarget = async (session: BrowserSession, point: Point): Promise<HitTarget | null> =>
  session.evaluate(
    (args: { x: number; y: number }): HitTarget | null => {
      const element = document.elementFromPoint(args.x, args.y);
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      const className = String((element as HTMLElement).className ?? "");
      return {
        tagName: element.tagName.toLowerCase(),
        id: element.id === "" ? null : element.id,
        className: className === "" ? null : className.slice(0, 120),
        isCanvas: element.tagName.toLowerCase() === "canvas",
        textSample: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 80),
        bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    },
    { x: point.x, y: point.y },
  );

/** Test seam: forget consumed plan ids. */
export const resetConsumedPlans = (): void => consumedPlans.clear();

export const capturePageSignature = async (session: BrowserSession): Promise<PageSignature> =>
  session.evaluate(() => {
    const text = document.body.innerText ?? "";
    // djb2: cheap, dependency-free, and good enough to tell "did the visible
    // text change" apart from "did it change length".
    let hash = 5381;
    for (let index = 0; index < text.length; index += 1) {
      hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
    }
    return {
    url: location.href,
    title: document.title,
    elementCount: document.querySelectorAll("*").length,
    textLength: text.length,
    textHash: (hash >>> 0).toString(16),
    canvasCount: document.querySelectorAll("canvas").length,
    visibleDialogCount: [...document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]')].filter(
      (element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      },
    ).length,
    };
  });

export const diffSignatures = (before: PageSignature, after: PageSignature): readonly string[] => {
  const changes: string[] = [];
  if (before.url !== after.url) changes.push(`url: ${before.url} -> ${after.url}`);
  if (before.title !== after.title) changes.push(`title: "${before.title}" -> "${after.title}"`);
  if (before.elementCount !== after.elementCount) {
    changes.push(`elementCount: ${String(before.elementCount)} -> ${String(after.elementCount)}`);
  }
  if (Math.abs(before.textLength - after.textLength) > 5) {
    changes.push(`textLength: ${String(before.textLength)} -> ${String(after.textLength)}`);
  } else if (before.textHash !== after.textHash) {
    changes.push(`textContent changed (hash ${before.textHash} -> ${after.textHash})`);
  }
  if (before.canvasCount !== after.canvasCount) {
    changes.push(`canvasCount: ${String(before.canvasCount)} -> ${String(after.canvasCount)}`);
  }
  if (before.visibleDialogCount !== after.visibleDialogCount) {
    changes.push(`visibleDialogCount: ${String(before.visibleDialogCount)} -> ${String(after.visibleDialogCount)}`);
  }
  return changes;
};

/**
 * Draws a crosshair at the intended point for the dry-run preview.
 * `pointer-events: none` guarantees it cannot intercept or alter any input.
 */
const drawMarker = async (session: BrowserSession, point: Point): Promise<void> => {
  await session.evaluate(
    (args: { x: number; y: number; markerId: string }) => {
      document.getElementById(args.markerId)?.remove();
      const marker = document.createElement("div");
      marker.id = args.markerId;
      marker.setAttribute("aria-hidden", "true");
      marker.style.cssText = [
        "position:fixed",
        `left:${String(args.x - 20)}px`,
        `top:${String(args.y - 20)}px`,
        "width:40px",
        "height:40px",
        "border:2px solid #ff2d55",
        "border-radius:50%",
        "box-shadow:0 0 0 2px rgba(255,255,255,0.9)",
        "pointer-events:none",
        "z-index:2147483647",
      ].join(";");

      const dot = document.createElement("div");
      dot.style.cssText = [
        "position:absolute",
        "left:17px",
        "top:17px",
        "width:6px",
        "height:6px",
        "background:#ff2d55",
        "border-radius:50%",
      ].join(";");
      marker.appendChild(dot);

      const label = document.createElement("div");
      label.textContent = `${String(Math.round(args.x))}, ${String(Math.round(args.y))}`;
      label.style.cssText = [
        "position:absolute",
        "left:46px",
        "top:10px",
        "font:12px/1.4 monospace",
        "color:#fff",
        "background:rgba(255,45,85,0.9)",
        "padding:2px 6px",
        "border-radius:3px",
        "white-space:nowrap",
      ].join(";");
      marker.appendChild(label);

      document.body.appendChild(marker);
    },
    { x: point.x, y: point.y, markerId: MARKER_ID },
  );
};

const removeMarker = async (session: BrowserSession): Promise<void> => {
  await session.evaluate((markerId: string) => {
    document.getElementById(markerId)?.remove();
  }, MARKER_ID);
};

/**
 * Plans a click on a catalogue UI element instead of a raw coordinate.
 *
 * This is the preferred path in Phase 2: the target is resolved from the live
 * DOM, so it survives viewport changes, and the element's own hit test must
 * pass before a plan is even allowed. Everything after this point - dry-run
 * preview, confirmation, single-use enforcement - is the same machinery that
 * guards coordinate clicks.
 */
export const planElementClick = async (
  session: BrowserSession,
  element: UiElementInfo,
  label: string,
): Promise<ClickPlan> => {
  if (!element.exists) {
    throw new ClickSafetyError(`Cannot plan a click on "${element.key}": no element matches ${element.selector}.`);
  }
  if (!element.visible || element.bounds === null) {
    throw new ClickSafetyError(`Cannot plan a click on "${element.key}": the element is not visible.`);
  }
  if (!element.interactive) {
    throw new ClickSafetyError(
      `Cannot plan a click on "${element.key}": pointer events cannot reach it (pointer-events: none).`,
    );
  }
  if (!element.hitTestPasses) {
    throw new ClickSafetyError(
      `Cannot plan a click on "${element.key}": it is covered by ${element.coveredBy ?? "another element"}.`,
    );
  }

  return await planClick(session, {
    point: rectCenter(element.bounds),
    label,
    target: element.bounds,
  });
};

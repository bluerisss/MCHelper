import type {
  BrowserSession,
  CanvasContextType,
  CanvasInfo,
  IframeInfo,
  RenderingTechnology,
} from "@gamepilot/core";

export interface CanvasInspectionOptions {
  /** Include canvases with zero area or `display:none`. Default: false. */
  readonly includeHidden?: boolean;
}

export interface CanvasInspection {
  readonly canvases: readonly CanvasInfo[];
  readonly iframes: readonly IframeInfo[];
  readonly devicePixelRatio: number;
  /** True when the page contains cross-origin frames that cannot be inspected. */
  readonly hasOpaqueFrames: boolean;
}

interface RawCanvas {
  index: number;
  selector: string;
  id: string | null;
  className: string | null;
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  bounds: { x: number; y: number; width: number; height: number };
  contextType: string | null;
  contextRequested: string[];
  visible: boolean;
  frame: string;
}

interface RawIframe {
  index: number;
  src: string | null;
  name: string | null;
  bounds: { x: number; y: number; width: number; height: number };
  sameOrigin: boolean;
}

interface RawInspection {
  canvases: RawCanvas[];
  iframes: RawIframe[];
  devicePixelRatio: number;
  hasOpaqueFrames: boolean;
}

const KNOWN_CONTEXTS: readonly CanvasContextType[] = ["2d", "webgl", "webgl2", "webgpu", "bitmaprenderer"];

const toContextType = (raw: string | null): CanvasContextType => {
  if (raw === null) return "unknown";
  const normalized = raw.toLowerCase();
  if (normalized === "experimental-webgl") return "webgl";
  return (KNOWN_CONTEXTS as readonly string[]).includes(normalized)
    ? (normalized as CanvasContextType)
    : "unknown";
};

/**
 * Enumerates visible canvases, their geometry, and - where observable - the
 * graphics context they actually use.
 *
 * Only publicly observable DOM/CSSOM properties are read. Nothing inspects game
 * memory, and no pixel data is extracted here.
 */
export const inspectCanvases = async (
  session: BrowserSession,
  options: CanvasInspectionOptions = {},
): Promise<CanvasInspection> => {
  const raw = await session.evaluate(collectFromPage, { includeHidden: options.includeHidden ?? false });

  const canvases: CanvasInfo[] = raw.canvases.map((entry) => {
    const scaleX = entry.cssWidth > 0 ? entry.width / entry.cssWidth : 0;
    const scaleY = entry.cssHeight > 0 ? entry.height / entry.cssHeight : 0;
    const dpr = raw.devicePixelRatio;
    const mismatched =
      Math.abs(scaleX - scaleY) > 0.01 || (scaleX > 0 && Math.abs(scaleX - dpr) > 0.01);
    return {
      index: entry.index,
      selector: entry.selector,
      id: entry.id,
      className: entry.className,
      width: entry.width,
      height: entry.height,
      cssWidth: entry.cssWidth,
      cssHeight: entry.cssHeight,
      bounds: entry.bounds,
      contextType: toContextType(entry.contextType),
      contextEvidence: entry.contextType !== null ? "observed-getContext" : "undetermined",
      visible: entry.visible,
      scaleX,
      scaleY,
      hasCoordinateScaling: mismatched,
      frame: entry.frame,
    };
  });

  return {
    canvases,
    iframes: raw.iframes,
    devicePixelRatio: raw.devicePixelRatio,
    hasOpaqueFrames: raw.hasOpaqueFrames,
  };
};

/** Derives the page's rendering technology from the inspected canvases. */
export const deriveRenderingTechnology = (canvases: readonly CanvasInfo[]): RenderingTechnology => {
  const visible = canvases.filter((canvas) => canvas.visible);
  if (visible.length === 0) return canvases.length === 0 ? "dom" : "unknown";
  const types = new Set(visible.map((canvas) => canvas.contextType));
  if (types.size > 1) return "mixed";
  const [only] = [...types];
  switch (only) {
    case "2d":
      return "canvas-2d";
    case "webgl":
      return "webgl";
    case "webgl2":
      return "webgl2";
    case "webgpu":
      return "webgpu";
    default:
      return "unknown";
  }
};

/** Serialized into the page. Must stay self-contained - no closures over module scope. */
function collectFromPage(args: { includeHidden: boolean }): RawInspection {
  const cssPath = (element: Element): string => {
    if (element.id !== "") return `#${CSS.escape(element.id)}`;
    const parts: string[] = [];
    let current: Element | null = element;
    while (current !== null && parts.length < 6) {
      const parent: Element | null = current.parentElement;
      if (parent === null) {
        parts.unshift(current.tagName.toLowerCase());
        break;
      }
      const siblings = [...parent.children].filter((child) => child.tagName === current!.tagName);
      const position = siblings.indexOf(current) + 1;
      parts.unshift(
        siblings.length > 1
          ? `${current.tagName.toLowerCase()}:nth-of-type(${String(position)})`
          : current.tagName.toLowerCase(),
      );
      if (parent.id !== "") {
        parts.unshift(`#${CSS.escape(parent.id)}`);
        break;
      }
      current = parent;
    }
    return parts.join(" > ");
  };

  const isVisible = (element: Element, rect: DOMRect): boolean => {
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
  };

  const bridge = (window as unknown as {
    __gamePilot?: { get(target: object): { requested: string[]; effective: string | null } | null };
  }).__gamePilot;

  const canvases: RawCanvas[] = [];
  const iframes: RawIframe[] = [];
  let hasOpaqueFrames = false;
  let canvasIndex = 0;

  const collectDocument = (doc: Document, frameLabel: string, offsetX: number, offsetY: number): void => {
    for (const canvas of [...doc.querySelectorAll("canvas")]) {
      const rect = canvas.getBoundingClientRect();
      const visible = isVisible(canvas, rect);
      if (!visible && !args.includeHidden) continue;
      const record = bridge?.get(canvas) ?? null;
      canvases.push({
        index: canvasIndex++,
        selector: cssPath(canvas),
        id: canvas.id === "" ? null : canvas.id,
        className: canvas.className === "" ? null : String(canvas.className),
        width: canvas.width,
        height: canvas.height,
        cssWidth: rect.width,
        cssHeight: rect.height,
        bounds: {
          x: rect.x + offsetX,
          y: rect.y + offsetY,
          width: rect.width,
          height: rect.height,
        },
        contextType: record?.effective ?? null,
        contextRequested: record?.requested ?? [],
        visible,
        frame: frameLabel,
      });
    }
  };

  collectDocument(document, "main", 0, 0);

  const frameElements = [...document.querySelectorAll("iframe")];
  frameElements.forEach((frame, index) => {
    const rect = frame.getBoundingClientRect();
    let sameOrigin = false;
    let innerDocument: Document | null = null;
    try {
      innerDocument = frame.contentDocument;
      sameOrigin = innerDocument !== null;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) hasOpaqueFrames = true;
    iframes.push({
      index,
      src: frame.src === "" ? null : frame.src,
      name: frame.name === "" ? null : frame.name,
      bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      sameOrigin,
    });
    if (innerDocument !== null) {
      collectDocument(innerDocument, frame.src === "" ? `iframe[${String(index)}]` : frame.src, rect.x, rect.y);
    }
  });

  return { canvases, iframes, devicePixelRatio: window.devicePixelRatio, hasOpaqueFrames };
}

import type { BrowserSession, OverlayInfo } from "@gamepilot/core";

export interface OverlayScanOptions {
  /** Ignore overlays covering less than this fraction of the viewport. Default 0.05. */
  readonly minViewportFraction?: number;
}

/**
 * Finds elements that would intercept pointer events over the game surface:
 * fixed/absolute positioned boxes with a stacking z-index.
 *
 * Needed because a click into the game area is meaningless while a modal,
 * loading screen, or cookie banner sits on top of it.
 */
export const scanOverlays = async (
  session: BrowserSession,
  options: OverlayScanOptions = {},
): Promise<readonly OverlayInfo[]> =>
  session.evaluate(
    (args: { minFraction: number }): OverlayInfo[] => {
      const viewportArea = window.innerWidth * window.innerHeight;
      if (viewportArea === 0) return [];

      const describe = (element: Element): string => {
        if (element.id !== "") return `#${CSS.escape(element.id)}`;
        const classes = String((element as HTMLElement).className ?? "")
          .split(/\s+/)
          .filter((token) => token.length > 0)
          .slice(0, 2)
          .map((token) => `.${CSS.escape(token)}`)
          .join("");
        return `${element.tagName.toLowerCase()}${classes}`;
      };

      const results: OverlayInfo[] = [];
      for (const element of [...document.body.querySelectorAll("*")].slice(0, 4000)) {
        const style = getComputedStyle(element);
        if (style.position !== "fixed" && style.position !== "absolute" && style.position !== "sticky") continue;
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        if (style.pointerEvents === "none") continue;

        // `z-index: auto` still paints above earlier siblings and still
        // receives pointer events, so it cannot be filtered out here.
        const parsedZ = Number.parseInt(style.zIndex, 10);
        const zIndex = Number.isFinite(parsedZ) ? parsedZ : 0;

        const rect = element.getBoundingClientRect();
        const fraction = (rect.width * rect.height) / viewportArea;
        if (fraction < args.minFraction) continue;

        results.push({
          selector: describe(element),
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          zIndex,
          coversViewportFraction: Math.min(1, Number(fraction.toFixed(4))),
          textSample: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
        });
      }

      return results.sort((a, b) => b.zIndex - a.zIndex).slice(0, 15);
    },
    { minFraction: options.minViewportFraction ?? 0.05 },
  );

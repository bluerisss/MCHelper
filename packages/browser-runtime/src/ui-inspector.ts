import type { BrowserSession, UiElementInfo, UiElementSpec } from "@gamepilot/core";

/**
 * Resolves a catalogue of UI elements against the live page.
 *
 * Everything an automation needs before touching an element is gathered in one
 * page round-trip: existence, visibility, whether pointer events can reach it,
 * its box, and whether anything is covering it. Reading all of it up front is
 * what makes a later click verifiable instead of hopeful.
 */
export const inspectUiElements = async (
  session: BrowserSession,
  specs: readonly UiElementSpec[],
): Promise<readonly UiElementInfo[]> =>
  session.evaluate((entries: readonly UiElementSpec[]): UiElementInfo[] => {
    const describe = (element: Element): string => {
      if (element.id !== "") return `#${element.id}`;
      const classes = String((element as HTMLElement).className ?? "")
        .split(/\s+/)
        .filter((token) => token.length > 0)
        .slice(0, 2)
        .map((token) => `.${token}`)
        .join("");
      return `${element.tagName.toLowerCase()}${classes}`;
    };

    // Only the element's own computed value matters. `pointer-events: none` on
    // an ancestor does not disable a descendant that sets `auto` again - which
    // is exactly how this game composites its HUD over the canvas. Whether
    // something is actually reachable is settled by the hit test below.
    const acceptsPointerEvents = (element: Element): boolean =>
      getComputedStyle(element).pointerEvents !== "none";

    return entries.map((spec): UiElementInfo => {
      let matches: Element[] = [];
      try {
        matches = [...document.querySelectorAll(spec.selector)];
      } catch {
        matches = []; // An invalid selector is a catalogue bug, not a crash.
      }
      if (spec.textContains !== undefined) {
        const needle = spec.textContains.toLowerCase();
        matches = matches.filter((element) => (element.textContent ?? "").toLowerCase().includes(needle));
      }
      // Prefer a rendered match over a hidden one with the same selector.
      const element =
        matches.find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }) ?? matches[0];

      if (element === undefined) {
        return {
          key: spec.key,
          selector: spec.selector,
          exists: false,
          visible: false,
          interactive: false,
          bounds: null,
          text: "",
          hitTestPasses: false,
          coveredBy: null,
        };
      }

      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity) > 0;

      let hitTestPasses = false;
      let coveredBy: string | null = null;
      if (visible) {
        const centreX = rect.x + rect.width / 2;
        const centreY = rect.y + rect.height / 2;
        const inViewport =
          centreX >= 0 && centreY >= 0 && centreX <= window.innerWidth && centreY <= window.innerHeight;
        if (inViewport) {
          const atPoint = document.elementFromPoint(centreX, centreY);
          if (atPoint !== null) {
            hitTestPasses = element === atPoint || element.contains(atPoint);
            if (!hitTestPasses) coveredBy = describe(atPoint);
          }
        } else {
          coveredBy = "outside-viewport";
        }
      }

      return {
        key: spec.key,
        selector: spec.selector,
        exists: true,
        visible,
        interactive: visible && acceptsPointerEvents(element),
        bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        text: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
        hitTestPasses,
        coveredBy,
      };
    });
  }, specs);

/** Convenience: index a catalogue read by key. */
export const byKey = (elements: readonly UiElementInfo[]): ReadonlyMap<string, UiElementInfo> =>
  new Map(elements.map((element) => [element.key, element]));

/**
 * Which catalogue entries are currently usable. This is how level-dependent
 * UI is handled: the catalogue is one fixed list, and what a given character
 * can reach is decided at run time by what is actually on screen.
 */
export const availableKeys = (elements: readonly UiElementInfo[]): readonly string[] =>
  elements.filter((element) => element.interactive && element.hitTestPasses).map((element) => element.key);

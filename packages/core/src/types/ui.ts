import type { BoundingRect } from "./geometry";

/**
 * A DOM element the automation can address by selector.
 *
 * Phase 2 prefers these over canvas coordinates: a selector survives viewport
 * changes and can be verified before it is clicked, which a raw coordinate
 * cannot.
 */
export interface UiElementInfo {
  /** Catalogue key, e.g. `"chat.send"`. Stable across game UI changes. */
  readonly key: string;
  readonly selector: string;
  readonly exists: boolean;
  readonly visible: boolean;
  /** False when the element or an ancestor is `pointer-events: none`. */
  readonly interactive: boolean;
  readonly bounds: BoundingRect | null;
  readonly text: string;
  /**
   * True when `elementFromPoint` at the element's centre resolves to this
   * element (or a descendant). False means something is covering it.
   */
  readonly hitTestPasses: boolean;
  /** Selector-ish description of whatever is covering it, when it is covered. */
  readonly coveredBy: string | null;
}

/** A catalogue entry: the stable key plus the game's current selector for it. */
export interface UiElementSpec {
  readonly key: string;
  readonly selector: string;
  /** Optional: only match when the element's text contains this. */
  readonly textContains?: string;
}

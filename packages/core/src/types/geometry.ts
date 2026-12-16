/** Game-agnostic geometry primitives. Pixel values are CSS pixels unless stated. */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface BoundingRect extends Point, Size {}

export interface ViewportInfo extends Size {
  /** `window.devicePixelRatio` as reported by the page. */
  readonly devicePixelRatio: number;
}

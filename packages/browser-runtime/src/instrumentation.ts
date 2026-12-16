/**
 * Page-side instrumentation installed before any game script runs.
 *
 * It is a *recorder*, not a modifier: `getContext` is wrapped so the requested
 * context type can be observed, and the original implementation is always
 * called with the original arguments. Nothing about rendering changes, and no
 * game state is read. This exists because guessing the rendering technology
 * from the DOM is unreliable, and probing `getContext` after the fact would
 * itself create a context on an unused canvas.
 */
export const canvasInstrumentationScript = (): void => {
  interface Record_ {
    requested: string[];
    effective: string | null;
  }
  interface Bridge {
    version: number;
    get(target: object): Record_ | null;
  }

  const w = window as unknown as { __gamePilot?: Bridge };
  if (w.__gamePilot !== undefined) return;

  const registry = new WeakMap<object, Record_>();
  const recordFor = (target: object): Record_ => {
    let entry = registry.get(target);
    if (entry === undefined) {
      entry = { requested: [], effective: null };
      registry.set(target, entry);
    }
    return entry;
  };

  w.__gamePilot = {
    version: 1,
    get: (target: object): Record_ | null => registry.get(target) ?? null,
  };

  const wrapGetContext = (proto: { getContext?: unknown } | undefined): void => {
    if (proto === undefined || typeof proto.getContext !== "function") return;
    const original = proto.getContext as (...args: unknown[]) => unknown;
    proto.getContext = function patchedGetContext(this: object, ...args: unknown[]): unknown {
      const result = original.apply(this, args);
      try {
        const type = typeof args[0] === "string" ? args[0] : "unknown";
        const entry = recordFor(this);
        if (!entry.requested.includes(type)) entry.requested.push(type);
        if (result !== null && result !== undefined && entry.effective === null) entry.effective = type;
      } catch {
        // Recording must never break the game.
      }
      return result;
    };
  };

  wrapGetContext(HTMLCanvasElement.prototype as unknown as { getContext?: unknown });
  if (typeof OffscreenCanvas !== "undefined") {
    wrapGetContext(OffscreenCanvas.prototype as unknown as { getContext?: unknown });
  }

  // Link a canvas to the OffscreenCanvas that renders on its behalf, so a
  // worker-driven WebGL game is still attributable to the visible element.
  const transfer = HTMLCanvasElement.prototype.transferControlToOffscreen as
    | ((this: HTMLCanvasElement) => OffscreenCanvas)
    | undefined;
  if (typeof transfer === "function") {
    HTMLCanvasElement.prototype.transferControlToOffscreen = function patchedTransfer(
      this: HTMLCanvasElement,
    ): OffscreenCanvas {
      const offscreen = transfer.call(this);
      try {
        const entry = recordFor(this);
        if (!entry.requested.includes("offscreen")) entry.requested.push("offscreen");
        const link = recordFor(offscreen);
        // Mirror the offscreen record onto the visible canvas lazily.
        Object.defineProperty(entry, "effective", {
          configurable: true,
          get: () => link.effective,
          set: () => undefined,
        });
      } catch {
        // Ignore.
      }
      return offscreen;
    };
  }
};

/**
 * Toolchain shim, not instrumentation.
 *
 * esbuild-based TypeScript loaders (tsx, and esbuild with `keepNames`) rewrite
 * named inner functions to `__name(fn, "fn")`. Playwright ships page functions
 * to the browser via `Function.prototype.toString`, so those rewritten calls
 * arrive in a context where `__name` does not exist and every `evaluate`
 * containing a named inner function throws `ReferenceError: __name`.
 *
 * Defining an identity `__name` restores the original semantics. It never
 * overwrites an existing global and is non-enumerable, so page code that
 * enumerates `window` is unaffected.
 *
 * It is authored as a raw source string on purpose: written as TypeScript it
 * would be rewritten by the very transform it compensates for, and would throw
 * `ReferenceError: __name` while trying to define `__name`.
 */
export const TOOLCHAIN_SHIM_SOURCE = [
  "(() => {",
  "  if (typeof globalThis.__name === 'function') return;",
  "  Object.defineProperty(globalThis, '__name', {",
  "    value: function (fn) { return fn; },",
  "    writable: true, configurable: true, enumerable: false",
  "  });",
  "})();",
].join("\n");

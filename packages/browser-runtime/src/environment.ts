import type { BrowserSession, DiscoveryEnvironment } from "@gamepilot/core";

/**
 * Reads publicly observable browser capabilities.
 *
 * WebGL/WebGPU support is probed on a *detached* canvas created by the probe
 * itself, so the game's own canvases are never touched.
 */
export const probeEnvironment = async (session: BrowserSession): Promise<DiscoveryEnvironment> =>
  session.evaluate(() => {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;

    let webglVendor: string | null = null;
    let webglRenderer: string | null = null;
    let webgl2Supported = false;

    try {
      const gl2 = probe.getContext("webgl2");
      webgl2Supported = gl2 !== null;
      const gl = gl2 ?? probe.getContext("webgl");
      if (gl !== null) {
        const info = gl.getExtension("WEBGL_debug_renderer_info");
        if (info !== null) {
          webglVendor = String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL));
          webglRenderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
        } else {
          webglVendor = String(gl.getParameter(gl.VENDOR));
          webglRenderer = String(gl.getParameter(gl.RENDERER));
        }
      }
    } catch {
      // Leave as null - unavailable WebGL is itself a finding.
    }

    return {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      languages: [...navigator.languages],
      hardwareConcurrency: navigator.hardwareConcurrency,
      webglVendor,
      webglRenderer,
      webgl2Supported,
      webgpuAvailable: "gpu" in navigator,
      offscreenCanvasAvailable: typeof OffscreenCanvas !== "undefined",
    };
  });

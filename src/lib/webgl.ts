/**
 * Detects WebGL without trusting a thrown error to be silent. The check runs
 * once per page load and caches the answer, so a fallback panel does not retry
 * the context on every render. Both contexts are tried: slow or software GPUs
 * often expose webgl2 only, and some older machines expose webgl1 only.
 */
export type WebglSupport = "webgl2" | "webgl" | "none" | "unknown";

let cached: WebglSupport | null = null;

export function parseWebglProbe(webgl2: boolean, webgl1: boolean): WebglSupport {
  if (webgl2) return "webgl2";
  if (webgl1) return "webgl";
  return "none";
}

export function probeWebgl(): WebglSupport {
  if (cached) return cached;
  if (typeof document === "undefined") return "unknown";
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = document.createElement("canvas");
    const two = canvas.getContext("webgl2");
    if (two) {
      cached = parseWebglProbe(true, false);
      return cached;
    }
    const one = canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
    cached = parseWebglProbe(false, Boolean(one));
    return cached;
  } catch {
    cached = parseWebglProbe(false, false);
    return cached;
  } finally {
    // Free the probe context; browsers cap how many may be alive at once.
    try {
      const context = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
      (context as WebGLRenderingContext | null)?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      /* nothing to release */
    }
  }
}

/** Test hook: forget a previous probe. */
export function resetWebglProbe(): void {
  cached = null;
}

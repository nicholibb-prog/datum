/**
 * Detects WebGL without trusting a thrown error to be silent. The check runs
 * once per page load and caches the answer, so a fallback panel does not retry
 * the context on every render. Both contexts are tried: slow or software GPUs
 * often expose webgl2 only, and some older machines expose webgl1 only.
 */
export type WebglSupport = "webgl2" | "webgl" | "none" | "blocked" | "unknown";

let cached: WebglSupport | null = null;

export function parseWebglProbe(webgl2: boolean, webgl1: boolean): WebglSupport {
  if (webgl2) return "webgl2";
  if (webgl1) return "webgl";
  return "none";
}

type CanvasFactory = () => HTMLCanvasElement;

function defaultCanvas(): HTMLCanvasElement {
  return document.createElement("canvas");
}

/**
 * `none` means the browser answered and has no context to give: that is a
 * property of the machine and is cached. `blocked` means the browser threw
 * while handing one over (GPU process restarted, too many live contexts). The
 * desk must not call that "this browser has no WebGL" and must not cache it,
 * because a reload of the panel can still succeed.
 */
export function probeWebgl(create: CanvasFactory = defaultCanvas): WebglSupport {
  if (cached) return cached;
  if (typeof document === "undefined" && create === defaultCanvas) return "unknown";
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = create();
    const two = canvas.getContext("webgl2");
    if (two) {
      cached = parseWebglProbe(true, false);
      return cached;
    }
    const one = canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
    cached = parseWebglProbe(false, Boolean(one));
    return cached;
  } catch {
    // Deliberately not cached: the next probe may get a context.
    return "blocked";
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

export interface PixelRatioTarget {
  setPixelRatio(ratio: number): void;
}

/**
 * three-render-objects (behind react-globe.gl) sets the device pixel ratio once,
 * when it builds the renderer, and never again. A window dragged from a 1x panel
 * to a 2x one therefore keeps painting at the old ratio. Same clamp as upstream.
 */
export function pixelRatioFor(devicePixelRatio: number): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) return 1;
  return Math.min(2, Math.max(1, devicePixelRatio));
}

/** Applies the clamped ratio and returns it, so a caller can skip a no-op. */
export function applyPixelRatio(target: PixelRatioTarget | null | undefined, devicePixelRatio: number): number {
  const ratio = pixelRatioFor(devicePixelRatio);
  target?.setPixelRatio(ratio);
  return ratio;
}

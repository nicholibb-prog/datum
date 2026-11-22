/** The minute timer is always unref'd so a shutdown is not held open by the poller. */
export function timerShouldUnref(_env: Record<string, string | undefined> = process.env): boolean {
  void _env;
  return true;
}

/**
 * Next calls instrumentation register() on the Node server without always
 * setting NEXT_RUNTIME. Skipping unless the value is exactly "nodejs" left
 * the cache cold until the first HTTP request. Edge and the production build
 * still skip.
 */
export function shouldBootWarm(env: { NEXT_RUNTIME?: string; NEXT_PHASE?: string; [key: string]: string | undefined }): boolean {
  if (env.NEXT_PHASE === "phase-production-build") return false;
  if (env.NEXT_RUNTIME === "edge") return false;
  return true;
}

export function bootWarm(
  env: { NEXT_RUNTIME?: string; NEXT_PHASE?: string; [key: string]: string | undefined },
  warm: () => void,
  log: (error: unknown) => void = console.error,
): boolean {
  if (!shouldBootWarm(env)) return false;
  try {
    warm();
    return true;
  } catch (error) {
    log(error);
    return false;
  }
}

/** t2469: 2 GB (Node's default here) was exhausted after boot; the desk keeps
 *  ~5k rows plus Next's workers, so pin a 6 GB heap when the caller set none. */
export function heapFlag(env: Record<string, string | undefined> = process.env): string | null {
  if ((env.NODE_OPTIONS ?? "").includes("max-old-space-size")) return null;
  if ((env.NODE_OPTIONS ?? "").includes("--max-old")) return null;
  return "--max-old-space-size=6144";
}

/** First response waits out the flight, but returns early once rows exist. */
export function bootReady(input: { elapsedMs: number; flight: boolean; political: number; budgetMs?: number }): boolean {
  const budget = input.budgetMs ?? 90_000;
  if (input.elapsedMs >= budget) return true;
  if (!input.flight) return true;
  if (input.political > 0 && input.elapsedMs >= 12_000) return true;
  return false;
}

export function pollDelayMs(phase: "fetching" | "settled"): number {
  return phase === "fetching" ? 5_000 : 15_000;
}

export function railPollPlan(phase: "fetching" | "settled"): { immediate: true; delayMs: number } {
  return { immediate: true, delayMs: pollDelayMs(phase) };
}

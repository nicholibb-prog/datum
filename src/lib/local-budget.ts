/**
 * Item 75: `/api/summarize` spends local model time, and nothing limited it.
 * A page script (or anything else on loopback) could queue a summarize per
 * headline in a loop and keep the resident model busy indefinitely.
 *
 * Two rules, both per caller:
 *   - a sliding budget (6 in 60 s) so a burst is bounded;
 *   - one request in flight, so a slow model cannot be piled up.
 *
 * Pure class with an injectable `now` so the window is testable without timers.
 */
export const DEFAULT_LIMIT = 6;
export const DEFAULT_WINDOW_MS = 60_000;

export interface BudgetGrant {
  ok: true;
  /** Call exactly once when the work is finished, in a `finally`. */
  release: () => void;
}

export interface BudgetRefusal {
  ok: false;
  retryAfterSec: number;
}

export class LocalBudget {
  private readonly hits = new Map<string, number[]>();
  private readonly busy = new Set<string>();
  /** One model call at a time: the local daemon serves one GPU. */
  private inFlight = 0;

  constructor(
    private readonly limit = DEFAULT_LIMIT,
    private readonly windowMs = DEFAULT_WINDOW_MS,
    private readonly concurrency = 1,
  ) {}

  take(key: string, now = Date.now()): BudgetGrant | BudgetRefusal {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.limit || this.busy.has(key) || this.inFlight >= this.concurrency) {
      this.hits.set(key, recent);
      const oldest = recent[0];
      const waitMs = oldest == null ? 0 : this.windowMs - (now - oldest);
      // Never tell a caller to retry in 0 s while it is still over budget.
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    this.busy.add(key);
    this.inFlight += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.busy.delete(key);
        this.inFlight = Math.max(0, this.inFlight - 1);
      },
    };
  }

  /** Test/ops helper: current budget state for one caller. */
  state(key: string, now = Date.now()): { used: number; inFlight: boolean; global: number } {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    return { used: recent.length, inFlight: this.busy.has(key), global: this.inFlight };
  }
}

/** Shared instance for the route (module scope survives across requests). */
export const summarizeBudget = new LocalBudget();

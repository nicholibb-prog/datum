import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readSnapshot } from "@/lib/cache";
import { resetDesk, trackFlight } from "@/lib/desk-store";

/**
 * W05d / T01-1: on a cold desk `readSnapshot` could join the poller's publish
 * flight. `publish()` -> `trackFlight(buildAndPublish)` resolves `void`, not a
 * Snapshot, and `readDesk` cast it: `readSnapshot` then spread `undefined` and
 * returned `{ freshness }` only. A first page load painted an empty rail with
 * no phase/pending information instead of the "fetching" state.
 */
function reset(): void {
  const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  resetDesk();
}

const previousSeed = process.env.DATUM_SEED;

beforeEach(() => {
  reset();
  delete process.env.DATUM_SEED;
});

afterEach(() => {
  reset();
  vi.unstubAllGlobals();
  if (previousSeed === undefined) delete process.env.DATUM_SEED;
  else process.env.DATUM_SEED = previousSeed;
});

describe("readSnapshot on a cold desk (W05d, T01-1)", () => {
  it("returns a complete fetching snapshot while the poller's void flight holds the slot", async () => {
    // The poller's publish registers in the one flight slot and resolves void,
    // exactly like publish() -> trackFlight(buildAndPublish).
    const flight = trackFlight(async () => undefined);

    const snap = await readSnapshot();

    expect(Array.isArray(snap.events)).toBe(true);
    expect(snap.events).toEqual([]);
    expect(Array.isArray(snap.depth)).toBe(true);
    expect(snap.depth).toEqual([]);
    expect(snap.stale).toBe(true);
    expect(snap.partial).toBe(false);
    expect(snap.phase).toBe("fetching");
    expect(snap.pending.length).toBeGreaterThan(0);
    expect(typeof snap.revision).toBe("string");
    expect(snap.revision.length).toBeGreaterThan(0);
    expect(typeof snap.generatedAt).toBe("number");
    expect(Array.isArray(snap.feeds)).toBe(true);

    await flight;
  });

  it("serves the complete published snapshot once the cold build lands", async () => {
    const cold = await readSnapshot();
    expect(Array.isArray(cold.events)).toBe(true);

    const warm = await readSnapshot();
    expect(Array.isArray(warm.events)).toBe(true);
    expect(typeof warm.revision).toBe("string");
    expect(warm.revision).not.toBe("cold");
    expect(typeof warm.generatedAt).toBe("number");
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSnapshot } from "@/lib/cache";
import { resetDesk } from "@/lib/desk-store";

/**
 * T01b -- the cold-read shape defect, kept out of the green route set until
 * W05d lands.
 *
 * A cold `readSnapshot()` races the boot publish. `warmDesk` starts
 * `publish()` -> `trackFlight(buildAndPublish)`, and that flight resolves
 * `void`, not a Snapshot. `readDesk` (src/lib/desk-store.ts:93) awaits it and
 * casts the result to `Snapshot`, so the first cold read returns
 * `{ freshness }` only: no `events`, `revision`, `stale`, `generatedAt`, or
 * `feeds`. The first `GET /api/events` of a process is then shapeless and has
 * no ETag.
 */
const previousSeed = process.env.DATUM_SEED;

function reset(): void {
  const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  resetDesk();
}

beforeEach(() => {
  reset();
  process.env.DATUM_SEED = "1";
});

afterEach(() => {
  reset();
  if (previousSeed === undefined) delete process.env.DATUM_SEED;
  else process.env.DATUM_SEED = previousSeed;
});

describe("readSnapshot cold shape (SPEC.md:58)", () => {
  it("a cold read returns a complete Snapshot, not a bare freshness stamp", async () => {
    const snap = await readSnapshot();
    expect(Array.isArray(snap.events)).toBe(true);
    expect(typeof snap.revision).toBe("string");
    expect(typeof snap.stale).toBe("boolean");
    expect(typeof snap.generatedAt).toBe("number");
    expect(Array.isArray(snap.feeds)).toBe(true);
  });
});

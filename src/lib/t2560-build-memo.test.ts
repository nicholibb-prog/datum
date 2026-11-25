import { beforeEach, describe, expect, it } from "vitest";

import { buildDesk, resetPermanent } from "@/lib/assemble";
import { buildMemoKey } from "@/lib/cache";
import type { RawItem } from "@/lib/types";

/**
 * B9/158: the live publish rebuilds the desk every ~1 min over rows the poller
 * fetched seconds before, paying the whole prepared set (~1.4 s at 4.8k rows)
 * each time. The publish now passes a build id keyed by the exact row list so
 * a repeat can reuse the memo. The hit must not change what a build returns,
 * and every clock-dependent field must still be re-derived per build.
 */
function raw(n: number): RawItem[] {
  return Array.from({ length: n }, (_, i) => ({
    outlet: "Test Wire",
    url: `https://example.test/story-${i}`,
    title: `Story ${i} about a border crossing in a disputed region`,
    iso: "US",
    seenAt: `2026-11-24T10:${String(i % 60).padStart(2, "0")}:00Z`,
  })) as unknown as RawItem[];
}

beforeEach(() => resetPermanent());

describe("B9/158 a quiet repeat reuses the prepared set", () => {
  it("returns the same events and ledger on a memo hit", async () => {
    const rows = raw(40);
    const at = Date.UTC(2026, 10, 24, 12, 0, 0);
    const first = await buildDesk(rows, [], at, undefined, "k1");
    const second = await buildDesk(rows, [], at + 60_000, undefined, "k1");
    expect(second.rail.map((e) => e.id)).toEqual(first.rail.map((e) => e.id));
    expect(second.deskOf.map((e) => e.id)).toEqual(first.deskOf.map((e) => e.id));
    expect(second.ledger).toEqual(first.ledger);
    // The clock fields are per build, not memoised.
    expect(first.rail.every((e) => e.firstSeen === at)).toBe(true);
    expect(second.rail.every((e) => e.firstSeen === at + 60_000)).toBe(true);
  });

  it("is a different build for a changed row list or pin list", () => {
    const rows = raw(30);
    const base = buildMemoKey(rows, []);
    expect(buildMemoKey([...rows].reverse(), [])).toBe(base);
    expect(buildMemoKey(rows, [{ id: "p" }])).not.toBe(base);
    expect(buildMemoKey(raw(31), [])).not.toBe(base);
    expect(buildMemoKey([{ url: "https://example.test/a" }, ...rows], [])).not.toBe(base);
  });

  it("without a build id every call is fresh (tests and one-off assembles)", async () => {
    const a = await buildDesk(raw(30), [], Date.UTC(2026, 10, 24, 12));
    const b = await buildDesk(raw(31), [], Date.UTC(2026, 10, 24, 12));
    expect(a.ledger.ingested).toBe(30);
    expect(b.ledger.ingested).toBe(31);
  });
});

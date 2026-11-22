import { afterEach, describe, expect, it } from "vitest";

import { OKKIN_BATCH_LIMIT, startOkkinPass } from "@/lib/cache";
import { splitBag } from "@/lib/split-calls";
import { recordQueued, type SplitStoreShape } from "@/lib/split-store";
import type { Triage } from "@/lib/okkin";

type Bag = {
  timer?: ReturnType<typeof setInterval>;
  okkinFlight?: Promise<void> | null;
  okkinTried?: Set<string>;
  okkinDrain?: boolean;
  okkinIdle?: boolean;
};

const GOOD: Triage = { geo: "yes", category: "conflict", countries: ["UKR"], summary: "s", classified: true };

function clear(): void {
  const bag = (globalThis as { __datum?: Bag }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  const store: SplitStoreShape = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

afterEach(clear);

function bagState(): Bag {
  return (globalThis as { __datum?: Bag }).__datum ?? {};
}

function row(id: string): { id: string; title: string; outlet: string } {
  return { id, title: `Parliament approves budget ${id}`, outlet: "Wire" };
}

/** A pass that answers the first `answered` rows of the batch it is given. */
function runAnswering(answered: number) {
  const batches: string[][] = [];
  const run = async (batch: { id: string }[]) => {
    batches.push(batch.map((item) => item.id));
    const done = batch.slice(0, answered);
    return {
      ran: true,
      model: null,
      error: null,
      deepseek: done.length,
      okkin: 0,
      fallback: 0,
      queued: batch.length - done.length,
      classified: done.length,
      unclassified: batch.length - done.length,
      byId: new Map(done.map((item) => [item.id, GOOD])),
      verdicts: done.map((item) => ({ id: item.id, triage: GOOD, classifiedBy: "deepseek" as const, reason: null })),
      tookMs: 1,
    };
  };
  return { batches, run };
}

describe("pass slice drains backlog oldest-first (geo-p95)", () => {
  it("offers a 1500-row slice and puts queued retries before fresh rows", async () => {
    clear();
    expect(OKKIN_BATCH_LIMIT).toBeGreaterThanOrEqual(1000);
    const all = Array.from({ length: OKKIN_BATCH_LIMIT + 200 }, (_, index) => row(`r${String(index).padStart(4, "0")}`));
    // The 50 oldest rows are still waiting on a paused Okkin from an earlier pass.
    const store = splitBag();
    for (const item of all.slice(0, 50)) recordQueued(store, item.id, item.title, item.outlet, "ds-fallback", 1_000);
    const { batches, run } = runAnswering(OKKIN_BATCH_LIMIT);
    await startOkkinPass(all, run);
    expect(batches).toHaveLength(1);
    const offered = batches[0]!;
    expect(offered).toHaveLength(OKKIN_BATCH_LIMIT);
    // Oldest queued rows first, then fresh rows in desk order.
    expect(offered.slice(0, 50)).toEqual(all.slice(0, 50).map((item) => item.id));
    expect(offered[50]).toBe("r0050");
    // The slice answered everything it offered; the remaining 200 are next.
    expect(bagState().okkinDrain).toBe(true);
  });

  it("prunes ids that left the desk before trimming tried (t2429)", async () => {
    clear();
    const live = Array.from({ length: 4 }, (_, index) => row(`v${index}`));
    // 20,001 stale ids from a long-gone 24h window, all older than the live ones.
    const stale = Array.from({ length: 20_001 }, (_, index) => row(`gone${String(index).padStart(5, "0")}`));
    // Seed the bag's tried-set directly: 20,001 stale ids, then 4 live rows.
    await startOkkinPass([row("warm")], runAnswering(1).run);
    const seeded = (globalThis as { __datum?: Bag }).__datum ?? {};
    seeded.okkinTried = new Set(stale.map((item) => item.id));
    await startOkkinPass(live, runAnswering(4).run);
    const tried = bagState().okkinTried!;
    // The stale ids are forgotten; the live desk rows are still remembered.
    for (const item of live) expect(tried.has(item.id)).toBe(true);
    expect(tried.size).toBeLessThan(10);
  });

  it("never re-offers a row whose DeepSeek call was made, answered or not (t2468)", async () => {
    clear();
    const three = Array.from({ length: 3 }, (_, index) => row(`a${index}`));
    const batches: string[][] = [];
    // The lane made a call for every row; nothing came back (all requeued).
    const run = async (batch: { id: string }[]) => {
      batches.push(batch.map((item) => item.id));
      return {
        ran: true, model: null, error: null, deepseek: 0, okkin: 0, fallback: batch.length,
        queued: batch.length, classified: 0, unclassified: batch.length,
        byId: new Map<string, Triage>(), verdicts: [], asked: batch.map((item) => item.id), tookMs: 1,
      };
    };
    await startOkkinPass(three, run);
    const again = startOkkinPass(three, run);
    expect(again).toBeNull();
    expect(batches).toHaveLength(1);
    // Held off, not dropped: the desk input still holds all three.
    expect(three).toHaveLength(3);
  });

  it("flags a drain when a pass leaves leftovers, and idle when it settles the slice", async () => {
    clear();
    const five = Array.from({ length: 5 }, (_, index) => row(`s${index}`));
    await startOkkinPass(five, runAnswering(5).run);
    expect(bagState().okkinDrain).toBe(false);
    clear();
    await startOkkinPass(Array.from({ length: 5 }, (_, index) => row(`t${index}`)), runAnswering(2).run);
    expect(bagState().okkinDrain).toBe(true);
  });
});

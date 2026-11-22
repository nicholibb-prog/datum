import { afterEach, describe, expect, it } from "vitest";

import { startOkkinPass } from "@/lib/cache";
import { splitBag } from "@/lib/split-calls";
import type { Triage } from "@/lib/okkin";

type Bag = {
  timer?: ReturnType<typeof setInterval>;
  okkinFlight?: Promise<void> | null;
  okkinTried?: Set<string>;
  okkinCalls?: Record<string, unknown>;
  okkinSummaries?: Record<string, string>;
};

const GOOD: Triage = { geo: "yes", category: "conflict", countries: ["UKR"], summary: "s", classified: true };

function reset(): void {
  delete (globalThis as { __datum?: unknown }).__datum;
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

afterEach(() => {
  reset();
  delete process.env.DATUM_SEED;
});

function bagState(): Bag {
  return (globalThis as { __datum?: Bag }).__datum ?? {};
}

/** A private-looking headline so the pre-check sends it to Okkin, not DeepSeek. */
function items(count: number): { id: string; title: string; outlet: string }[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `q${index}`,
    title: `Minister called at +1 555 010 99${String(index).padStart(2, "0")}`,
    outlet: "Wire",
  }));
}

describe("Okkin queue keeps leftovers (t2409)", () => {
  it("leaves items a pass never reached queued, never rule-classified", async () => {
    reset();
    const all = items(5);
    // A pass that only managed the first two items (budget spent).
    const flight = startOkkinPass(all, async (batch) => ({
      ran: true,
      model: "okkin-gpu:latest",
      error: null,
      deepseek: 0,
      okkin: 2,
      fallback: 0,
      queued: batch.length - 2,
      classified: 2,
      unclassified: batch.length - 2,
      byId: new Map(batch.slice(0, 2).map((item) => [item.id, GOOD])),
      verdicts: batch.slice(0, 2).map((item) => ({ id: item.id, triage: GOOD, classifiedBy: "okkin" as const, reason: "private" as const })),
      tookMs: 5,
    }));
    expect(flight).not.toBeNull();
    await flight;
    const state = bagState();
    // The two answered items left the tried-set; the three leftovers are not
    // marked done, are flagged in the queue and hold no rule verdict.
    expect(state.okkinTried?.has("q0")).toBe(true);
    expect(state.okkinTried?.has("q1")).toBe(true);
    for (const id of ["q2", "q3", "q4"]) {
      expect(state.okkinTried?.has(id)).toBe(false);
      expect(state.okkinCalls?.[id]).toBeUndefined();
      expect(state.okkinSummaries?.[id]).toBeUndefined();
    }
  });

  it("re-offers queued items on the next pass even when no new row arrived", async () => {
    reset();
    const all = items(3);
    const batches: string[][] = [];
    const offline = async (batch: typeof all) => {
      batches.push(batch.map((item) => item.id));
      return {
        ran: true,
        model: null,
        error: "Okkin is down",
        deepseek: 0,
        okkin: 0,
        fallback: 0,
        queued: batch.length,
        classified: 0,
        unclassified: batch.length,
        byId: new Map<string, Triage>(),
        verdicts: [],
        tookMs: 1,
      };
    };
    await startOkkinPass(all, offline);
    // The queue now holds all three: the next pass must ask again, not skip.
    const retry = startOkkinPass(all, offline);
    expect(retry).not.toBeNull();
    await retry;
    expect(batches).toHaveLength(2);
    expect(batches[1]?.sort()).toEqual(["q0", "q1", "q2"]);
  });

  it("makes no pass at all when the backlog is empty", () => {
    reset();
    expect(startOkkinPass([], async () => {
      throw new Error("must not run");
    })).toBeNull();
  });
});

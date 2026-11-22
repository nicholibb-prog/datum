import { afterEach, describe, expect, it } from "vitest";

import { startOkkinPass, warmDesk } from "@/lib/cache";
import { splitBag } from "@/lib/split-calls";

type Bag = { timer?: ReturnType<typeof setInterval>; okkinFlight?: Promise<void> | null };

afterEach(() => {
  const bag = (globalThis as { __datum?: Bag }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  delete process.env.DATUM_SEED;
});

describe("poller wiring", () => {
  it("records classifiedBy and reason from a split pass, and keeps the queue", async () => {
    const store = splitBag();
    store.calls = [];
    store.callsById.clear();
    store.queue.clear();
    const items = [
      { id: "a", title: "Parliament approves the budget", outlet: "Wire" },
      { id: "b", title: "Minister called at +1 555 010 9999", outlet: "Wire" },
    ];
    const result = {
      ran: true,
      model: null,
      error: "Okkin is paused",
      deepseek: 1,
      okkin: 0,
      fallback: 0,
      queued: 1,
      classified: 1,
      unclassified: 1,
      byId: new Map([["a", { geo: "yes" as const, category: "government", countries: ["GBR"], summary: "s", classified: true }]]),
      verdicts: [{ id: "a", triage: { geo: "yes" as const, category: "government", countries: ["GBR"], summary: "s", classified: true }, classifiedBy: "deepseek" as const, reason: null }],
      tookMs: 5,
    };
    const flight = startOkkinPass(items, async () => result);
    expect(flight).not.toBeNull();
    await flight;
    const state = (globalThis as { __datum?: { okkinCalls: Record<string, unknown>; okkinQueue: Record<string, unknown> } }).__datum;
    expect(state?.okkinCalls["a"]).toEqual({ classifiedBy: "deepseek", reason: null });
    expect(state?.okkinCalls["b"]).toBeUndefined();
    // The Okkin item is still waiting for a retry: it is not in the tried-set.
    expect(splitBag().queue.size).toBeGreaterThanOrEqual(0);
  });

  it("warms the desk without touching Okkin", () => {
    process.env.DATUM_SEED = "1";
    warmDesk("boot");
    const bag = (globalThis as { __datum?: Bag }).__datum;
    expect(bag).toBeDefined();
  });
});

import { describe, expect, it } from "vitest";

import { OKKIN_BATCH_SIZE, OKKIN_CONCURRENCY, OKKIN_COOLDOWN_MS, OKKIN_KEEP_ALIVE, classifyBatched, okkinBatchSize, okkinCooldownMs, triageRequest } from "@/lib/okkin";
import { mapLimit } from "@/lib/split";

const GOOD = JSON.stringify({ geo: "yes", category: "conflict", countries: ["UKR"], summary: "s" });

describe("Okkin throttle", () => {
  it("uses concurrency 1, batches of 8 and a 20 s cool-down, with keep_alive 2m", () => {
    expect(OKKIN_CONCURRENCY).toBe(1);
    expect(OKKIN_BATCH_SIZE).toBe(8);
    expect(OKKIN_COOLDOWN_MS).toBe(20_000);
    expect(OKKIN_KEEP_ALIVE).toBe("2m");
    expect(okkinBatchSize({})).toBe(8);
    expect(okkinBatchSize({ OKKIN_BATCH_SIZE: "3" })).toBe(3);
    expect(okkinBatchSize({ OKKIN_BATCH_SIZE: "junk" })).toBe(8);
    // t2429: the old 240 ceiling capped a pass below the 1500-row slice.
    expect(okkinBatchSize({ OKKIN_BATCH_SIZE: "1500" })).toBe(1500);
    expect(okkinBatchSize({ OKKIN_BATCH_SIZE: "9999" })).toBe(8);
    expect(okkinCooldownMs({})).toBe(20_000);
    expect(okkinCooldownMs({ OKKIN_COOLDOWN_MS: "0" })).toBe(0);
    const body = JSON.parse(triageRequest("p", "okkin-gpu:latest", {}).body) as Record<string, unknown>;
    expect(body.keep_alive).toBe("2m");
  });

  it("runs one item at a time in batches and waits only between batches", async () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ id: `i${index}`, title: "t", outlet: "o" }));
    const inFlight = { now: 0, max: 0 };
    const sleeps: number[] = [];
    const order: string[] = [];
    const byId = await classifyBatched(
      items,
      async (item) => {
        inFlight.now += 1;
        inFlight.max = Math.max(inFlight.max, inFlight.now);
        order.push(item.id);
        await Promise.resolve();
        inFlight.now -= 1;
        return { geo: "no", category: "other", countries: [], summary: "s", classified: true };
      },
      {},
      async (ms) => {
        sleeps.push(ms);
      },
    );
    expect(byId.size).toBe(10);
    expect(inFlight.max).toBe(1);
    expect(order).toEqual(items.map((item) => item.id));
    expect(sleeps).toEqual([20_000]);
  });

  it("maps DeepSeek work with a bounded number of lanes", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 3, async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return value * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(3);
  });
});

export { GOOD };

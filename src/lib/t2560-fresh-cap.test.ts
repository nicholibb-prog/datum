import { beforeEach, describe, expect, it } from "vitest";

import { freshnessNow, freshStore, recordPublished, resetFreshness } from "@/lib/freshness-store";
import { MAX_SAMPLES } from "@/lib/lag-math";

/**
 * geo-p95: the sample buffer used to evict by INSERT order. A full desk of
 * 5000 samples showed only 88 rows in the 24 h window, the last of them 56 min
 * old, and the p95 read ~29 min high. A full buffer must keep the newest.
 */
const DAY = 24 * 60 * 60_000;

function fill(store: ReturnType<typeof freshStore>, fetchedAt: number, tag: string): void {
  for (let i = 0; i < MAX_SAMPLES; i += 1) store.items.set(`${tag}-${i}`, { id: `${tag}-${i}`, publishedAt: fetchedAt, fetchedAt, shownAt: fetchedAt, synthetic: false, shown: true });
}

beforeEach(() => resetFreshness());

describe("geo-p95 sample cap", () => {
  it("keeps a new row when the buffer is full of rows past the 24 h window", () => {
    const store = freshStore();
    const now = Date.UTC(2026, 10, 24, 18, 0, 0);
    fill(store, now - DAY - 60_000, "dead");
    recordPublished(store, "fresh-1", now, now);
    expect(store.items.has("fresh-1")).toBe(true);
    expect(store.items.has("dead-10")).toBe(false);
    expect(store.items.size).toBeLessThan(MAX_SAMPLES);

    const report = freshnessNow(now + 1_000);
    expect(report.last30m.n).toBe(1);
    expect(report.last30m.maxMs).toBeLessThan(2 * 60_000);
  });

  it("drops the oldest fetch, not the first-inserted key", () => {
    const store = freshStore();
    const now = Date.UTC(2026, 10, 24, 18, 0, 0);
    fill(store, now - 2 * 60 * 60_000, "old");
    // A few rows inside the window, one of them inserted first.
    for (let i = 0; i < 10; i += 1) recordPublished(store, `live-${i}`, now - 60_000, now - 60_000);
    expect(store.items.size).toBe(MAX_SAMPLES);
    recordPublished(store, "fresh-2", now, now);
    expect(store.items.has("fresh-2")).toBe(true);
    expect(store.items.has("live-0")).toBe(true);
    expect(store.items.has("old-0")).toBe(false);
  });
});

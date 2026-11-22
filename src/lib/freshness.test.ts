import { describe, expect, it } from "vitest";

import {
  FAST_INTERVAL_MS,
  SLOW_MIN_INTERVAL_MS,
  HOST_GAP_MS,
  isFastFeed,
  jitterCeiling,
  jitterMs,
  maxPollIntervalMs,
  nextPollAt,
  pollIntervalMs,
  type CadenceFeed,
} from "@/lib/freshness";
import { FEEDS } from "@/lib/feeds";

const wire: CadenceFeed = { id: "afp", outletClass: "wire", layer: "political", intervalMs: 15 * 60_000 };
const broadcast: CadenceFeed = { id: "rfi", outletClass: "broadcaster", layer: "political", intervalMs: 15 * 60_000 };
const press: CadenceFeed = { id: "local", outletClass: "local_press", layer: "political", intervalMs: 20 * 60_000 };
const official: CadenceFeed = { id: "ec", outletClass: "official", layer: "political", intervalMs: 60 * 60_000 };
const quake: CadenceFeed = { id: "usgs", outletClass: "dataset", layer: "physical", intervalMs: 10 * 60_000 };

describe("poll cadence", () => {
  it("polls wires and breaking broadcasters every 60-120 s", () => {
    for (const feed of [wire, broadcast, quake]) {
      expect(isFastFeed(feed)).toBe(true);
      const interval = pollIntervalMs(feed);
      expect(interval).toBe(FAST_INTERVAL_MS);
      expect(interval).toBeGreaterThanOrEqual(60_000);
      expect(interval + jitterCeiling(interval)).toBeLessThanOrEqual(120_000);
    }
  });

  it("never polls any other feed slower than 120 s (t2468)", () => {
    for (const feed of [press, official]) {
      expect(pollIntervalMs(feed)).toBeLessThanOrEqual(SLOW_MIN_INTERVAL_MS);
      expect(pollIntervalMs(feed)).toBeGreaterThan(0);
    }
    expect(pollIntervalMs(official)).toBe(SLOW_MIN_INTERVAL_MS);
  });

  it("keeps a configured cadence tighter than the slow cap", () => {
    expect(pollIntervalMs({ ...press, intervalMs: 90_000 })).toBe(90_000);
  });

  it("covers every configured feed: fast <=120 s, everything <=120 s", () => {
    for (const feed of FEEDS) {
      const interval = pollIntervalMs(feed);
      if (isFastFeed(feed)) expect(interval + jitterCeiling(interval)).toBeLessThanOrEqual(120_000);
      else expect(interval).toBeLessThanOrEqual(SLOW_MIN_INTERVAL_MS);
    }
  });

  it("jitters deterministically and inside the ceiling", () => {
    expect(jitterMs("afp", 1, 1000)).toBe(jitterMs("afp", 1, 1000));
    for (let cycle = 0; cycle < 50; cycle += 1) {
      const j = jitterMs("afp", cycle, 1000);
      expect(j).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(1000);
    }
    expect(jitterMs("afp", 1, 0)).toBe(0);
    expect(jitterCeiling(FAST_INTERVAL_MS)).toBeLessThanOrEqual(120_000);
  });

  it("schedules the next poll with jitter and honours the host gap", () => {
    const now = 1_000_000;
    const next = nextPollAt(wire, now, 3, true);
    expect(next).toBeGreaterThanOrEqual(now + FAST_INTERVAL_MS);
    expect(next).toBeLessThanOrEqual(now + FAST_INTERVAL_MS + jitterCeiling(FAST_INTERVAL_MS));
    const floor = now + HOST_GAP_MS + 10 * 60_000;
    expect(nextPollAt(wire, now, 3, true, floor)).toBe(floor);
    expect(nextPollAt(wire, now, 3, false)).toBe(now + FAST_INTERVAL_MS);
    expect(maxPollIntervalMs(wire)).toBe(FAST_INTERVAL_MS + 120_000);
  });
});

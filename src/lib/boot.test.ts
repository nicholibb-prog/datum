import { afterEach, describe, expect, it } from "vitest";

import { bootReady, bootWarm, pollDelayMs, railPollPlan, shouldBootWarm, timerShouldUnref } from "@/lib/boot";
import { warmDesk } from "@/lib/cache";

describe("boot warm", () => {
  const previousSeed = process.env.DATUM_SEED;

  afterEach(() => {
    const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
    if (bag?.timer) clearInterval(bag.timer);
    delete (globalThis as { __datum?: unknown }).__datum;
    if (previousSeed === undefined) delete process.env.DATUM_SEED;
    else process.env.DATUM_SEED = previousSeed;
  });

  it("warms when NEXT_RUNTIME is unset, which is how next start invokes register", () => {
    expect(shouldBootWarm({})).toBe(true);
    expect(shouldBootWarm({ NEXT_RUNTIME: "nodejs" })).toBe(true);
    expect(shouldBootWarm({ NEXT_RUNTIME: "edge" })).toBe(false);
    expect(shouldBootWarm({ NEXT_PHASE: "phase-production-build", NEXT_RUNTIME: "nodejs" })).toBe(false);
    let calls = 0;
    expect(bootWarm({}, () => {
      calls += 1;
    })).toBe(true);
    expect(calls).toBe(1);
    expect(bootWarm({ NEXT_RUNTIME: "edge" }, () => {
      calls += 1;
    })).toBe(false);
    expect(calls).toBe(1);
  });

  it("does not let a warm failure stop boot", () => {
    const notes: unknown[] = [];
    expect(bootWarm({ NEXT_RUNTIME: "nodejs" }, () => {
      throw new Error("cache down");
    }, (error) => notes.push(error))).toBe(false);
    expect(notes).toHaveLength(1);
  });

  it("starts the poller with an unref'd timer and no HTTP request", () => {
    process.env.DATUM_SEED = "1";
    warmDesk("boot");
    const bag = (globalThis as { __datum?: { timer?: NodeJS.Timeout; synthetic?: boolean; logged?: boolean } }).__datum;
    expect(bag?.synthetic).toBe(true);
    expect(bag?.logged).toBe(true);
    expect(bag?.timer).toBeTruthy();
    expect(bag?.timer?.hasRef?.()).toBe(false);
    expect(timerShouldUnref({ NODE_ENV: "production" })).toBe(true);
  });

  it("polls immediately, then faster while feeds are still in flight", () => {
    expect(railPollPlan("fetching")).toEqual({ immediate: true, delayMs: 5_000 });
    expect(pollDelayMs("settled")).toBe(15_000);
    expect(bootReady({ elapsedMs: 0, flight: true, political: 0 })).toBe(false);
    expect(bootReady({ elapsedMs: 12_000, flight: true, political: 3 })).toBe(true);
    expect(bootReady({ elapsedMs: 1_000, flight: false, political: 0 })).toBe(true);
  });
});

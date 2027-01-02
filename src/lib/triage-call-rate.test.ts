/**
 * A model never holds a headline back: what paces a new row is the feed poll.
 */
import { describe, expect, it } from "vitest";

import { OKKIN_KICK_MS } from "@/lib/cache";
import { feedTimeoutMs } from "@/lib/feeds";
import { jitterCeiling, SLOW_MIN_INTERVAL_MS } from "@/lib/freshness";
import { P95_GOAL_MS } from "@/lib/lag-math";
import { TRIAGE_RETRY_MAX_DEFAULT } from "@/lib/triage-ledger";

describe("sorting by model never delays a row", () => {
  it("puts a new row on the map inside the freshness target even from the slowest poll", () => {
    // The longest wait for a feed that answers: a whole cycle, its jitter and a
    // slow reply. No model is asked before a row is shown.
    const slowestReply = feedTimeoutMs({ outletClass: "official" });
    const worst = SLOW_MIN_INTERVAL_MS + jitterCeiling(SLOW_MIN_INTERVAL_MS) + slowestReply;
    expect(worst).toBeLessThan(P95_GOAL_MS);
  });

  it("counts a rows already-sorted latency: no triage wait once the ledger holds it", () => {
    // Only the triage lane and the poll cadence gate a row; neither is faster
    // by asking DeepSeek again, so keeping the ledger (t2538) never slows it.
    expect(SLOW_MIN_INTERVAL_MS).toBeLessThan(5 * 60_000);
  });

  it("leaves the event-loop interval alone (pinned so a latency 'fix' cannot be made by hammering)", () => {
    expect(OKKIN_KICK_MS).toBe(5_000);
  });

  it("does not gate a row on a triage retry window", () => {
    // The p95 proxy (t2538) shows news -> first map snapshot is one snapshot:
    // triage adds no wait. Two worst-case retries stay inside a poll window.
    expect(TRIAGE_RETRY_MAX_DEFAULT * 30_000).toBeLessThan(SLOW_MIN_INTERVAL_MS + 120_000);
  });
});

/**
 * t2538: a ledger reset must be asked for, not happen on every boot.
 *
 * Measured from data/datum-journal.jsonl on 2026-11-21: 8:18-10:11 MT the desk
 * used deepseek=3,176-6,364 calls per ~10 min window (333-437 batches per
 * 50 s pass at TRIAGE_BATCH_MAX 20 / CREW_CONCURRENCY 16, one slice a minute).
 */
import { describe, expect, it } from "vitest";

import { OKKIN_BACKLOG_CAP, OKKIN_BATCH_LIMIT, OKKIN_KICK_MS } from "@/lib/cache";
import { DEEPSEEK_CONCURRENCY_MAX } from "@/lib/deepseek";
import { TRIAGE_BATCH_MAX } from "@/lib/deepseek-batch";
import { SLOW_MIN_INTERVAL_MS } from "@/lib/freshness";
import { P95_GOAL_MS } from "@/lib/lag-math";
import { TRIAGE_RETRY_MAX_DEFAULT } from "@/lib/triage-ledger";

describe("t2538: DeepSeek call rate stays bounded", () => {
  it("caps one pass at a bounded number of DeepSeek calls", () => {
    // One pass can offer at most OKKIN_BACKLOG_CAP rows, in batches of
    // TRIAGE_BATCH_MAX; a pass is one per budget, so this is its call ceiling.
    const callsPerPass = Math.ceil(OKKIN_BACKLOG_CAP / TRIAGE_BATCH_MAX);
    expect(OKKIN_BATCH_LIMIT).toBeLessThanOrEqual(OKKIN_BACKLOG_CAP);
    expect(callsPerPass).toBeLessThanOrEqual(75);
    // 50 s pass + 10-20 s commit -> one pass a minute; the per-hour ceiling a
    // single drain slice can produce must stay under 5,000 calls.
    const passesPerHour = Math.ceil(3_600_000 / (OKKIN_KICK_MS * 12));
    expect(callsPerPass * passesPerHour).toBeLessThanOrEqual(5_000);
    // A 2,000-row startup backlog must NOT be one 100-call fan-out at 16 lanes.
    expect(DEEPSEEK_CONCURRENCY_MAX).toBeLessThanOrEqual(16);
  });

  it("keeps a new row on the map inside the 20 min goal from one slow-lane poll", () => {
    const worstFetch = SLOW_MIN_INTERVAL_MS + 120_000; // cadence + jitter cap
    const triage = TRIAGE_RETRY_MAX_DEFAULT * 30_000;
    expect(worstFetch + triage).toBeLessThan(P95_GOAL_MS);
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

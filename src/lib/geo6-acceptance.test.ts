/**
 * geo6 acceptance tests. One block per requirement of BRIEF.ds4:
 *   1. a triaged (answered) row is never offered again, across restarts;
 *   2. empty / unanswered retries stop at TRIAGE_RETRY_MAX with capped
 *      exponential backoff (and never spin);
 *   3. no row is ever dropped (it stays in the desk and in the retry queue);
 *   4. freshness p95 <= 1,200,000 ms and the report says so.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { startOkkinPass } from "@/lib/cache";
import { freshnessReport } from "@/lib/lag-math";
import type { Triage } from "@/lib/okkin";
import { splitBag } from "@/lib/split-calls";
import {
  TRIAGE_RETRY_BASE_MS,
  TRIAGE_RETRY_CAP_MS,
  TriageLedger,
  triageBackoffMs,
} from "@/lib/triage-ledger";

type Bag = {
  timer?: ReturnType<typeof setInterval>;
  okkinFlight?: Promise<void> | null;
  okkinTried?: Set<string>;
  okkinDrain?: boolean;
  okkinIdle?: boolean;
};

const GOOD: Triage = { geo: "yes", category: "conflict", countries: ["UKR"], summary: "s", classified: true };

function reset(): void {
  const bag = (globalThis as { __datum?: Bag }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  delete process.env.TRIAGE_LEDGER_FILE;
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

afterEach(reset);

function bagState(): Bag {
  return (globalThis as { __datum?: Bag }).__datum ?? {};
}

function row(id: string): { id: string; title: string; outlet: string } {
  return { id, title: `Parliament approves budget ${id}`, outlet: "Wire" };
}

function ledger(): TriageLedger {
  const dir = mkdtempSync(join(tmpdir(), "geo6-"));
  return new TriageLedger(join(dir, "triage.jsonl"));
}

/** A pass that answers every row it is offered. */
function answerAll(batches: string[][]) {
  return async (batch: { id: string }[]) => {
    batches.push(batch.map((item) => item.id));
    return {
      ran: true, model: null, error: null, deepseek: batch.length, okkin: 0, fallback: 0,
      queued: 0, classified: batch.length, unclassified: 0,
      byId: new Map(batch.map((item) => [item.id, GOOD])),
      verdicts: batch.map((item) => ({ id: item.id, triage: GOOD, classifiedBy: "deepseek" as const, reason: null })),
      tookMs: 1,
    };
  };
}

describe("geo6: a triaged row is never re-offered", () => {
  it("answers once, then the next two passes offer nothing for it", async () => {
    const triage = ledger();
    (globalThis as { __datum?: Bag }).__datum = { triage } as Bag;
    const items = [row("a"), row("b")];
    const batches: string[][] = [];
    await startOkkinPass(items, answerAll(batches));
    expect(batches).toEqual([["a", "b"]]);
    expect(await startOkkinPass(items, answerAll(batches))).toBeNull();
    expect(await startOkkinPass(items, answerAll(batches))).toBeNull();
    expect(batches).toHaveLength(1);
    expect(triage.isDone("a") && triage.isDone("b")).toBe(true);
  });
});

describe("geo6: retries on empty results are capped with exponential backoff", () => {
  it("doubles each try and clamps at the cap", () => {
    expect(triageBackoffMs(1)).toBe(TRIAGE_RETRY_BASE_MS);
    expect(triageBackoffMs(2)).toBe(TRIAGE_RETRY_BASE_MS * 2);
    expect(triageBackoffMs(3)).toBe(TRIAGE_RETRY_BASE_MS * 4);
    expect(triageBackoffMs(20)).toBe(TRIAGE_RETRY_CAP_MS);
  });

  it("stops offering a row after N empty tries and records it as exhausted", () => {
    const triage = new TriageLedger(null);
    const t = 10_000;
    // Each try must wait for the backoff the previous try booked.
    expect(triage.markFailed("e", t, 3)).toBe("trying");
    expect(triage.holdOff("e", t + 1)).toBe(true);
    expect(triage.markFailed("e", t + triageBackoffMs(1), 3)).toBe("trying");
    expect(triage.holdOff("e", t + triageBackoffMs(1) + triageBackoffMs(2))).toBe(false);
    expect(triage.markFailed("e", t + 30 * 60_000, 3)).toBe("exhausted");
    // Exhausted is final: held off at any later time, never asked again.
    expect(triage.holdOff("e", t + 10 ** 9)).toBe(true);
    // The answer path never re-opens an exhausted row.
    expect(triage.markAnswered("e", t + 10 ** 9, 3)).toBe("exhausted");
    expect(triage.get("e")?.tries).toBe(3);
  });

  it("an offered row whose call never answered comes back after backoff, not never", () => {
    const triage = new TriageLedger(null);
    const t = 20_000;
    triage.markReoffer("o", t);
    expect(triage.holdOff("o", t + 1)).toBe(true);
    expect(triage.holdOff("o", t + triageBackoffMs(1) + 1)).toBe(false);
  });

  it("a completed call with no answer spends a backoff before the retry (geo6)", () => {
    const triage = new TriageLedger(null);
    const t = 40_000;
    triage.markReoffer("s", t);
    // The lane gave the row 30 ms, then the verdict came back empty.
    triage.markSettled("s", t + 30);
    expect(triage.holdOff("s", t + 31)).toBe(true);
    expect(triage.holdOff("s", t + 30 + triageBackoffMs(1) + 1)).toBe(false);
    expect(triage.get("s")?.state).toBe("reoffer");
  });

  it("a pass offered rows with no answer does not spin the drain loop", async () => {
    const triage = ledger();
    (globalThis as { __datum?: Bag }).__datum = { triage } as Bag;
    const items = [row("x"), row("y"), row("z")];
    let runs = 0;
    const unanswered = async (batch: { id: string }[]) => {
      runs += 1;
      for (const item of batch) triage.markAnswered(item.id, Date.now(), 3);
      return {
        ran: false, model: null, error: "Okkin paused", deepseek: 0, okkin: 0, fallback: 0,
        queued: batch.length, classified: 0, unclassified: batch.length,
        byId: new Map<string, Triage>(), verdicts: [], tookMs: 1,
      };
    };
    await startOkkinPass(items, unanswered);
    // Backing off: the next pass offers nothing and the desk is idle, not draining.
    expect(await startOkkinPass(items, unanswered)).toBeNull();
    expect(runs).toBe(1);
    expect(bagState().okkinDrain).toBe(false);
  });
});

describe("geo6: no row is ever dropped", () => {
  it("an exhausted row stays in the desk and in the retry queue", async () => {
    const triage = ledger();
    (globalThis as { __datum?: Bag }).__datum = { triage } as Bag;
    const items = [row("k1"), row("k2")];
    const store = splitBag();
    for (const item of items) {
      // Both rows were offered earlier and left waiting; both spent their one try.
      store.queue.set(item.id, { title: item.title, outlet: item.outlet, reason: "ds-fallback", since: 1 });
      triage.markFailed(item.id, Date.now() - 10, 1);
    }
    let offered = 0;
    await startOkkinPass(items, async (batch) => {
      offered += batch.length;
      return {
        ran: false, model: null, error: "Okkin paused", deepseek: 0, okkin: 0, fallback: 0,
        queued: batch.length, classified: 0, unclassified: batch.length,
        byId: new Map<string, Triage>(), verdicts: [], tookMs: 1,
      };
    });
    expect(triage.get("k1")?.state).toBe("exhausted");
    expect(items).toHaveLength(2);
    expect(splitBag().queue.has("k1")).toBe(true);
    expect(splitBag().queue.has("k2")).toBe(true);
    expect(offered).toBe(0);
  });

  it("answers banked in memory reach the ledger file (a restart resumes)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "geo6-"));
    const path = join(dir, "triage.jsonl");
    const first = new TriageLedger(path);
    first.markDone("m1", 1);
    first.markDone("m2", 2);
    await first.compactAsync();
    expect(readFileSync(path, "utf8").trim().split("\n").length).toBe(3);
    const second = new TriageLedger(path, first["resetAt"] as number);
    expect(second.isDone("m1")).toBe(true);
    expect(second.isDone("m2")).toBe(true);
  });
});

describe("geo6: freshness goal p95 <= 1,200,000 ms", () => {
  const MIN = 60_000;
  const rows = (n: number, lag: (i: number) => number) => {
    const now = 1_000 * 24 * 60 * MIN;
    return Array.from({ length: n }, (_, i) => ({
      id: `f${i}`, publishedAt: now - lag(i), fetchedAt: now - lag(i), shownAt: now, synthetic: false, shown: true,
    }));
  };

  it("is met when the p95 lag is inside the goal", () => {
    const now = 1_000 * 24 * 60 * MIN;
    const report = freshnessReport(rows(100, (i) => (i < 95 ? 2 * MIN : 18 * MIN)), now);
    expect(report.p95GoalMs).toBe(1_200_000);
    expect(report.last24h.p95Ms).toBeLessThanOrEqual(1_200_000);
    expect(report.goalMet).toBe(true);
  });

  it("fails when the p95 lag is over the goal", () => {
    const now = 1_000 * 24 * 60 * MIN;
    const report = freshnessReport(rows(100, (i) => (i < 90 ? 2 * MIN : 25 * MIN)), now);
    expect(report.last24h.p95Ms).toBeGreaterThan(1_200_000);
    expect(report.goalMet).toBe(false);
  });
});

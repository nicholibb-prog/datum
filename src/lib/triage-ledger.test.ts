/**
 * t2468: the persistent triage ledger. A row with any non-empty answer is
 * never offered again (across passes and restarts); an empty/errored row
 * retries at most N times with exponential backoff, then stays in the data
 * untriaged. Nothing here deletes a row.
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, afterEach, describe, expect, it } from "vitest";

import {
  TriageLedger,
  TRIAGE_RETRY_BASE_MS,
  TRIAGE_RETRY_MAX_DEFAULT,
  triageBackoffMs,
  triageRetryMax,
} from "@/lib/triage-ledger";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "datum-triage-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("triage ledger (t2468)", () => {
  it("reads the marker an older version wrote for a row whose call was running", () => {
    const path = join(dir, "ledger.jsonl");
    const t = 5_000;
    new TriageLedger(path, 9);
    appendFileSync(path, `${JSON.stringify({ id: "r1", s: "reoffer", at: t, n: 0, nextAt: t + 30_000 })}\n`);
    const later = new TriageLedger(path, 9);
    expect(later.holdOff("r1", t + 1)).toBe(true);
    expect(later.holdOff("r1", t + 30_001)).toBe(false);
  });

  it("gives back rows that ran out of tries since a day, and remembers it across a restart", () => {
    const path = join(dir, "ledger.jsonl");
    const ledger = new TriageLedger(path, 9);
    for (const [id, at] of [["old", 1_000], ["lost", 9_000]] as const) for (let n = 0; n < 3; n += 1) ledger.markFailed(id, at);
    ledger.markDone("answered", 9_000);
    expect(ledger.reopenExhausted(5_000, 10_000)).toBe(1);
    const again = new TriageLedger(path, 9);
    expect(again.holdOff("lost", 10_000)).toBe(false);
    expect(again.get("old")?.state).toBe("exhausted");
    expect(again.isDone("answered")).toBe(true);
  });

  it("defaults N to 3 and reads TRIAGE_RETRY_MAX", () => {
    expect(TRIAGE_RETRY_MAX_DEFAULT).toBe(3);
    expect(triageRetryMax({})).toBe(3);
    expect(triageRetryMax({ TRIAGE_RETRY_MAX: "5" })).toBe(5);
    expect(triageRetryMax({ TRIAGE_RETRY_MAX: "0" })).toBe(3);
    expect(triageRetryMax({ TRIAGE_RETRY_MAX: "junk" })).toBe(3);
  });

  it("backs off exponentially between empty tries", () => {
    expect(triageBackoffMs(1)).toBe(TRIAGE_RETRY_BASE_MS);
    expect(triageBackoffMs(2)).toBe(2 * TRIAGE_RETRY_BASE_MS);
    expect(triageBackoffMs(3)).toBe(4 * TRIAGE_RETRY_BASE_MS);
  });

  it("exhausts a row after N failed tries and never drops it", () => {
    const ledger = new TriageLedger(join(dir, "ledger.jsonl"));
    const t = 1_000_000;
    expect(ledger.markFailed("a", t)).toBe("trying");
    expect(ledger.holdOff("a", t + 1)).toBe(true);
    expect(ledger.holdOff("a", t + triageBackoffMs(1) + 1)).toBe(false);
    expect(ledger.markFailed("a", t + 10_000)).toBe("trying");
    expect(ledger.markFailed("a", t + 20_000)).toBe("exhausted");
    expect(ledger.holdOff("a", t + 10 ** 9)).toBe(true);
    expect(ledger.isDone("a")).toBe(false);
    const counts = ledger.counts(t);
    expect(counts.exhausted).toBe(1);
    expect(counts.done).toBe(0);
  });

  it("persists answers across a restart", () => {
    const path = join(dir, "ledger.jsonl");
    const first = new TriageLedger(path, 42);
    first.markDone("a", 1000);
    first.markFailed("b", 1000);
    expect(existsSync(path)).toBe(true);
    const second = new TriageLedger(path, 42);
    expect(second.isDone("a")).toBe(true);
    expect(second.holdOff("a", 10 ** 9)).toBe(true);
    expect(second.get("b")?.state).toBe("trying");
    expect(second.get("b")?.tries).toBe(1);
    expect(readFileSync(path, "utf8").trim().split("\n").length).toBe(3);
  });

  it("compacts through a temp file and rename, leaving no torn file (item 6)", async () => {
    const path = join(dir, "ledger.jsonl");
    const ledger = new TriageLedger(path, 5);
    ledger.markDone("a", 1000);
    ledger.markFailed("b", 1000);
    // Append-only writes already left the file current; `touch` stands for a
    // bound trim, which is the other reason a full rewrite runs.
    ledger.touch();
    await ledger.compactAsync();
    expect(ledger.flushed).toBe(true);
    expect(existsSync(`${path}.tmp`)).toBe(false);
    expect(readFileSync(path, "utf8").trim().split("\n").length).toBe(3);
    const again = new TriageLedger(path, 5);
    expect(again.isDone("a")).toBe(true);
    expect(again.get("b")?.tries).toBe(1);
  });

  it("skips the rewrite when the file already matches memory (item 165)", async () => {
    const path = join(dir, "ledger.jsonl");
    const ledger = new TriageLedger(path, 5);
    ledger.markDone("a", 1);
    const before = statSync(path).ino;
    await ledger.compactAsync();
    expect(statSync(path).ino).toBe(before);
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it("starts empty when the reset header differs", () => {
    const path = join(dir, "ledger.jsonl");
    new TriageLedger(path, 1).markDone("a", 1);
    const reset = new TriageLedger(path, 2);
    expect(reset.isDone("a")).toBe(false);
  });

  it("ignores a torn last line instead of crashing", () => {
    const path = join(dir, "ledger.jsonl");
    const ledger = new TriageLedger(path, 7);
    ledger.markDone("a", 1);
    appendFileSync(path, '{"id":"b","s":"do');
    const again = new TriageLedger(path, 7);
    expect(again.isDone("a")).toBe(true);
    expect(again.get("b")).toBeUndefined();
  });
});

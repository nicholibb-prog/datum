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

import { splitClassifyPass, triageHasAnswer, type SplitItem } from "@/lib/split";
import { splitBag } from "@/lib/split-calls";
import { triageLedgerForTests } from "@/lib/cache";
import {
  TriageLedger,
  TRIAGE_RETRY_BASE_MS,
  TRIAGE_RETRY_MAX_DEFAULT,
  triageBackoffMs,
  triageRetryMax,
} from "@/lib/triage-ledger";
import type { Triage } from "@/lib/okkin";

const ANSWER: Triage = { geo: "yes", category: "sanctions", countries: [], summary: "New sanctions on X", classified: true };
const EMPTY: Triage = { ...ANSWER, summary: "", classified: false };

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "datum-triage-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("triage ledger (t2468)", () => {
  it("persists the offer marker so a restart retries an unanswered row only after backoff (geo6)", () => {
    const path = join(dir, "ledger.jsonl");
    const t = 5_000;
    const first = new TriageLedger(path, 9);
    first.markReoffer("r1", t);
    first.markDone("r2", t);
    first.markReoffer("r2", t + 1);
    const second = new TriageLedger(path, 9);
    // An offered row whose call never answered is held off only while its
    // backoff runs, then offered again -- never lost, never asked twice at once.
    expect(second.holdOff("r1", t + 1)).toBe(true);
    expect(second.holdOff("r1", t + triageBackoffMs(1) + 1)).toBe(false);
    expect(second.get("r1")?.state).toBe("reoffer");
    // A finished answer is never downgraded by a later offer record.
    expect(second.isDone("r2")).toBe(true);
    // A held-off row past its backoff is due (nothing else re-queues it).
    const third = new TriageLedger(path, 9);
    third.markFailed("r3", t);
    expect(third.holdOff("r3", t + triageBackoffMs(1) + 1)).toBe(false);
    expect(first.counts(t).reoffer).toBe(0);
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

  it("treats an unclassified/empty triage as no answer", () => {
    expect(triageHasAnswer(ANSWER)).toBe(true);
    expect(triageHasAnswer(EMPTY)).toBe(false);
    expect(triageHasAnswer(null)).toBe(false);
    expect(triageHasAnswer({ ...ANSWER, summary: "", category: "unclassified" })).toBe(false);
  });

  it("asks an answered row exactly once across passes", async () => {
    const ledger = triageLedgerForTests();
    ledger.rewrite();
    const items: SplitItem[] = [{ id: "row-1", title: "Sanctions on X", outlet: "Reuters" }];
    let calls = 0;
    // t2560: the pass banks Okkin answers now; the ledger must still ask once.
    const doFetch = (async (url: string | URL) => {
      const href = String(url);
      if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
      calls += 1;
      return new Response(JSON.stringify({ response: JSON.stringify({ geo: "yes", category: "sanctions", countries: [], summary: "Sanctions on X" }) }), { status: 200 });
    }) as unknown as typeof fetch;
    const env = { OLLAMA_HOST: "127.0.0.1:11434" };
    const first = await splitClassifyPass(items, { env, doFetch, ledger });
    expect(first.okkin).toBe(1);
    expect(ledger.isDone("row-1")).toBe(true);
    const second = await splitClassifyPass(items, { env, doFetch, ledger });
    expect(calls).toBe(1);
    expect(second.skipped).toBe(1);
    expect(second.deepseek).toBe(0);
    // The row is still in the desk input; "skipped" only means not asked again.
    expect(items).toHaveLength(1);
    expect(splitBag().queue.has("row-1")).toBe(false);
  });
});

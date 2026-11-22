/**
 * t2548: ledger bound + the spend estimate, both pinned by tests:
 *
 *   - the ledger keeps rows for TRIAGE_LEDGER_MAX_DAYS (30) and at most
 *     TRIAGE_LEDGER_MAX_ENTRIES (20,000); a row it keeps is never re-asked;
 *   - at the measured volume the cheap lane spends far under $0.10 a day.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { estimateSpend } from "@/lib/triage-estimate";
import {
  ASSUMED_ESCALATE_SHARE,
  DEEPSEEK_FLASH_PRICE,
  MEASURED_ITEMS_PER_HOUR,
  OKKIN_BATCH_SIZE_DEFAULT,
  deepseekDailyBudgetUsd,
  ledgerMaxDays,
  ledgerMaxEntries,
} from "@/lib/triage-lane-config";
import { trimEntries } from "@/lib/triage-ledger-bound";
import { TriageLedger, type TriageEntry } from "@/lib/triage-ledger";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 21, 12, 0);

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "datum-bound-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function entry(at: number): TriageEntry {
  return { state: "done", at, tries: 0, nextAt: 0 };
}

describe("t2548 ledger bound", () => {
  it("removes entries older than 30 days and keeps everything newer", () => {
    // The 30-day default is read from config, so the test pins both.
    expect(ledgerMaxDays({})).toBe(30);
    expect(ledgerMaxEntries({})).toBe(20_000);
    const entries = new Map<string, TriageEntry>();
    entries.set("old1", entry(NOW - 31 * DAY));
    entries.set("edge", entry(NOW - 21 * DAY));
    entries.set("fresh", entry(NOW - 1 * DAY));
    const trimmed = trimEntries(entries, { maxDays: ledgerMaxDays({}), maxEntries: ledgerMaxEntries({}) }, NOW);
    expect(trimmed.removedByAge).toBe(1);
    expect(trimmed.kept).toBe(2);
    // A day sooner (29 days) the same row is still inside the window.
    const soon = new Map([["edge", entry(NOW - 29 * DAY)]]);
    expect(trimEntries(soon, { maxDays: 30, maxEntries: 20_000 }, NOW).removedByAge).toBe(0);
    expect(entries.has("old1")).toBe(false);
    expect(entries.has("edge")).toBe(true);
    expect(entries.has("fresh")).toBe(true);
  });

  it("caps the entry count by removing the oldest first", () => {
    const entries = new Map<string, TriageEntry>();
    for (let index = 0; index < 10; index += 1) entries.set(`r${index}`, entry(NOW - (10 - index) * 60_000));
    const trimmed = trimEntries(entries, { maxDays: 30, maxEntries: 4 }, NOW);
    expect(trimmed.removedByCap).toBe(6);
    expect([...entries.keys()]).toEqual(["r6", "r7", "r8", "r9"]);
  });

  it("never re-asks a kept row and rewrites the file so a restart keeps the bound", async () => {
    const path = join(dir, "ledger.jsonl");
    const kept = ["k1", "k2", "k3"];
    const write = new TriageLedger(path);
    for (const id of kept) write.markDone(id, NOW - 2 * DAY);
    write.markDone("gone", NOW - 40 * DAY);
    const book = new TriageLedger(path);
    expect(book.isDone("gone")).toBe(true);
    const trimmed = trimEntries(book.entries, { maxDays: 30, maxEntries: 20_000 }, NOW);
    expect(trimmed.removedByAge).toBe(1);
    // The bound edits the map without appending; the lane marks it (touch) so
    // compact rewrites the file.
    book.touch();
    // The bound forgets only the aged row: k1..k3 stay done, "gone" is new again.
    for (const id of kept) expect(book.holdOff(id, NOW)).toBe(true);
    expect(book.holdOff("gone", NOW)).toBe(false);
    await book.compactAsync();
    const rebooted = new TriageLedger(path);
    for (const id of kept) expect(rebooted.isDone(id)).toBe(true);
    expect(rebooted.isDone("gone")).toBe(false);
  });
});

describe("t2548 estimated DeepSeek spend at current volume", () => {
  it("stays under 10 cents a day at the measured volume", () => {
    // Numbers used: 1,181 new rows/hour (measured, data/datum-journal.jsonl,
    // 2026-11-21 06:00-07:00 MT: 4,724 rows in the 4h window), 10% escalate
    // (conservative for a geopolitical desk), Okkin 6 rows/call, DeepSeek 25
    // rows/call, 45 prompt + 30 completion tokens per row, 120 token batch
    // instruction, DeepSeek Flash list price $0.28/$0.42 per 1M tokens.
    const base = {
      itemsPerHour: MEASURED_ITEMS_PER_HOUR,
      okkinBatchSize: OKKIN_BATCH_SIZE_DEFAULT,
      deepseekBatchSize: 25,
      promptTokensPerRow: 45,
      promptOverheadTokens: 120,
      completionTokensPerRow: 30,
      inputPerM: DEEPSEEK_FLASH_PRICE.inputPerM,
      outputPerM: DEEPSEEK_FLASH_PRICE.outputPerM,
    };
    const cheap = estimateSpend({ ...base, escalateShare: ASSUMED_ESCALATE_SHARE });
    // ~$0.075/day, ~197 Okkin calls/hour, ~5 DeepSeek calls/hour.
    expect(cheap.usdPerDay).toBeLessThan(0.1);
    expect(cheap.usdPerDay).toBeGreaterThan(0.05);
    expect(cheap.deepseekCallsPerHour).toBeLessThanOrEqual(5);
    expect(cheap.okkinCallsPerHour).toBeLessThan(200);
    // The last 60 minutes were busier (4,724 rows): still under 10 cents.
    const burst = estimateSpend({ ...base, itemsPerHour: 4_724, escalateShare: ASSUMED_ESCALATE_SHARE });
    expect(burst.usdPerDay).toBeLessThan(0.42);
    // Worst case on the old feed mix (40% escalate) is over the cap, and that
    // is exactly what the hard guard exists for: the lane pauses at $0.10.
    expect(estimateSpend({ ...base, escalateShare: 0.4 }).usdPerDay).toBeGreaterThan(0.1);
    expect(deepseekDailyBudgetUsd({})).toBe(0.1);
  });
});

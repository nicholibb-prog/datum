/**
 * The ledger keeps rows for TRIAGE_LEDGER_MAX_DAYS (30) and at most
 * TRIAGE_LEDGER_MAX_ENTRIES (20,000). A row it keeps is never asked again.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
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

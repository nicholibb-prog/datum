/**
 * t2538 regression: a restart must RESUME the triage ledger, not reset it.
 *
 * On 2026-11-21 the desk made ~1,580 DeepSeek calls between 9:20 and 10:17 MT
 * and the supervisor restarted the app at 10:15. Every boot built the ledger
 * with `resetAt = Date.now()`; `load()` compared that fresh timestamp with the
 * file header, treated the ledger as "a new ledger reset", and rewrote the file
 * with its 3,000 answers gone. The next pass re-offered the whole desk
 * (deepseek=1371, asked=1500) and it happened again on the 10:16 boot.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { TriageLedger } from "@/lib/triage-ledger";

const dirs: string[] = [];

function ledgerPath(name: string): string {
  const dir = join(tmpdir(), "t2538-" + Math.random().toString(36).slice(2) + "-" + name);
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  return join(dir, "triage.jsonl");
}

afterEach(() => {
  delete process.env.TRIAGE_LEDGER_FILE;
});

describe("t2538: triage ledger survives a restart", () => {
  it("keeps banked answers when the process boots again a moment later", async () => {
    const path = ledgerPath("boot");
    const first = new TriageLedger(path);
    first.markDone("a", 1_000);
    first.markDone("b", 1_000);
    await first.compactAsync();
    // A fresh process builds the ledger with "now" as its reset time.
    const second = new TriageLedger(path);
    expect(second.isDone("a")).toBe(true);
    expect(second.isDone("b")).toBe(true);
    // ...and does not rewrite the file it just read.
    const third = new TriageLedger(path);
    expect(third.isDone("a")).toBe(true);
  });

  it("resumes the on-disk desk across many rapid restarts (the crash-loop case)", async () => {
    const path = ledgerPath("loop");
    const seed = new TriageLedger(path);
    for (let i = 0; i < 3_000; i += 1) seed.markDone(`row-${i}`, 1_000);
    await seed.compactAsync();
    for (let boot = 0; boot < 5; boot += 1) {
      const ledger = new TriageLedger(path);
      expect(ledger.counts(Date.now()).done).toBe(3_000);
      expect(ledger.holdOff("row-0", Date.now())).toBe(true);
    }
  });

  it("still starts empty when an older build wrote a header with no records", () => {
    const path = ledgerPath("oldheader");
    // Pre-t2538 header shape (header only, no records) from an older build.
    writeFileSync(path, JSON.stringify({ ledger: "datum-triage", v: 1, resetAt: 1 }) + "\n");
    const ledger = new TriageLedger(path);
    expect(ledger.counts(Date.now()).done).toBe(0);
    expect(ledger.holdOff("x", Date.now())).toBe(false);
  });
});

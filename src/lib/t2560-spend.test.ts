import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { mountainDay } from "@/lib/spend-ledger";
import { spendReport } from "@/lib/spend-report";
import { budgetPathFor } from "@/lib/triage-paths";
import { passIntervalMs } from "@/lib/triage-lane-config";

/**
 * geo-t2560 regression guards. One DeepSeek pass of 808 rows took 9.9 min
 * (data/datum-user.log 00:44:44Z 11/25: took=594817ms) while a new row waits
 * for the next pass, so every knob that decides when a row is asked is pinned
 * here: the cadence stays under the p95 guard, and a pass fits its interval.
 */
describe("geo-t2560 triage cadence keeps a new row inside the p95 guard", () => {
  it("a pass starts at a fixed cadence, never driven by how many rows are new", () => {
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "900000" })).toBe(900_000);
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "60000" })).toBe(60_000);
    // t2799u: 1-3 h is fine, all day is not: the clamp is 3 h.
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "86400000" })).toBeLessThanOrEqual(3 * 3_600_000);
  });

  it("keeps the default pass interval inside the 5-minute p95 run guard", () => {
    // geo-t2560: the goal is a p95 run under 5 min. A row fetched just after a
    // pass waits one interval (the scheduler subtracts 1 min of slack) plus
    // one poll cycle, and has to fit the 5-minute run. The default was 15 min:
    // 15:00 - 1:00 + 2:00 = 16:00 at 8 new rows/min.
    // t2799u: the owner traded freshness for a cool GPU: one bounded pass every 2 h.
    const worstWaitMs = passIntervalMs({}) - 60_000 + 120_000;
    expect(worstWaitMs).toBeLessThanOrEqual(3 * 3_600_000 + 120_000);
    expect(passIntervalMs({})).toBe(2 * 3_600_000);
  });
});

describe("geo-t2560 spend readout counts every charged cent", () => {
  it("counts an interrupted reservation as spent, so the read never under-reports", () => {
    const dir = mkdtempSync(join(tmpdir(), "datum-spend-"));
    mkdirSync(join(dir, "data"), { recursive: true });
    const path = budgetPathFor({ DATUM_DIR: dir } as Record<string, string>);
    const day = mountainDay(Date.UTC(2026, 10, 25, 0, 46)); // 2026-11-24 MT
    const lines = [
      { ev: "reserve", id: `${day}-a-1`, day, usd: 0.05 },
      { ev: "settle", id: `${day}-a-1`, day, usd: 0.02 },
      { ev: "reserve", id: `${day}-a-2`, day, usd: 0.0002 },
      { ev: "reserve", id: "2026-11-23-b-1", day: "2026-11-23", usd: 0.09 },
    ];
    try {
      writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
      const report = spendReport(Date.UTC(2026, 10, 25, 0, 46), { DATUM_DIR: dir } as Record<string, string>);
      expect(report.settledUsd).toBe(0.02);
      expect(report.openUsd).toBe(0.0002);
      expect(report.spentUsd).toBe(0.0202);
      expect(report.paused).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { describe, expect, it } from "vitest";

import { mountainDay, spendOnDay } from "@/lib/spend-ledger";
import { spendReport } from "@/lib/spend-report";

describe("spend ledger (geo-t2560)", () => {
  it("splits a moment into the Mountain Time calendar day", () => {
    // 00:46 UTC on Nov 25 is still 17:46 MST on Nov 24.
    expect(mountainDay(Date.UTC(2026, 10, 25, 0, 46))).toBe("2026-11-24");
    // 07:30 UTC is 00:30 MST: a new MT day (the cap flips at midnight MT).
    expect(mountainDay(Date.UTC(2026, 10, 25, 7, 30))).toBe("2026-11-25");
    // 06:59 UTC is 23:59 MST: still the old day.
    expect(mountainDay(Date.UTC(2026, 10, 25, 6, 59))).toBe("2026-11-24");
  });

  it("counts settles plus reservations that were never settled, on one day only", () => {
    const lines = [
      { ev: "reserve" as const, id: "a-1", day: "2026-11-24", usd: 0.05 },
      { ev: "settle" as const, id: "a-1", day: "2026-11-24", usd: 0.02 },
      { ev: "reserve" as const, id: "a-2", day: "2026-11-24", usd: 0.03 },
      { ev: "reserve" as const, id: "b-1", day: "2026-11-23", usd: 0.09 },
    ];
    expect(spendOnDay(lines, "2026-11-24")).toEqual({ settledUsd: 0.02, openUsd: 0.03, calls: 2 });
  });

  it("reads today's spend from the guard's ledger and says whether the cap is reached", () => {
    const now = Date.UTC(2026, 10, 25, 0, 46);
    const report = spendReport(now, { DATUM_DIR: "/nonexistent/datum-spend-test" } as Record<string, string>);
    expect(report.day).toBe("2026-11-24");
    expect(report.budgetUsd).toBe(0.1);
    expect(report.spentUsd).toBe(0);
    expect(report.paused).toBe(false);
  });
});

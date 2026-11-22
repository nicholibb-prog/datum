import { describe, expect, it } from "vitest";

import { fetchedLine } from "@/lib/lag-math";

function report(fetched30: number | null, fetched24: number | null) {
  const win = (fetchedMedianMs: number | null) => ({
    windowMs: 1_800_000,
    n: 10,
    medianMs: 100,
    p95Ms: 200,
    maxMs: 300,
    fetchedMedianMs,
    noPublish: 0,
    backlog: 0,
  });
  return {
    generatedAt: 0,
    last30m: win(fetched30),
    last24h: win(fetched24),
    all: win(fetched24),
    items: 10,
    noPublish: 0,
    p95GoalMs: 1_200_000,
    goalMet: false,
    basis: "last24h" as const,
  };
}

/** t2469: the dashboard shows publish->fetch so a late feed is not read as a slow desk. */
describe("fetched wait line (t2469)", () => {
  it("prints both windows in minutes and seconds", () => {
    expect(fetchedLine(report(511_000, 1_004_000))).toBe("Fetch wait 30m median 8m 31s · 24h median 16m 44s");
  });

  it("says -- when no row has a fetch time", () => {
    expect(fetchedLine(report(null, null))).toBe("Fetch wait 30m median -- · 24h median --");
  });
});

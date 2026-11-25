import { describe, expect, it } from "vitest";

import {
  BACKLOG_MS,
  OWN_POLL_MS,
  P95_GOAL_MS,
  availabilityAt,
  formatLag,
  freshnessLine,
  freshnessReport,
  median,
  percentile,
  type FreshnessItem,
} from "@/lib/lag-math";

const now = Date.parse("2026-11-15T12:00:00Z");
const MIN = 60_000;

function item(id: string, publishedAgoMin: number | null, shownAgoMin = 0, synthetic = false): FreshnessItem {
  const shownAt = now - shownAgoMin * MIN;
  return {
    id,
    publishedAt: publishedAgoMin == null ? null : shownAt - publishedAgoMin * MIN,
    fetchedAt: publishedAgoMin == null ? shownAt : shownAt - publishedAgoMin * MIN + 20_000,
    shownAt,
    synthetic,
  };
}

describe("percentile and median", () => {
  it("uses the nearest-rank definition", () => {
    expect(percentile([], 0.95)).toBeNull();
    expect(percentile([5], 0.5)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    // 20 values: p95 is rank 19 (the 19th smallest).
    const twenty = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(twenty, 0.95)).toBe(19);
    expect(percentile(twenty, 1)).toBe(20);
  });

  it("takes the median without mutating the input", () => {
    const values = [4, 1, 3, 2];
    expect(median(values)).toBe(2);
    expect(values).toEqual([4, 1, 3, 2]);
    expect(median([])).toBeNull();
  });
});

describe("lag report", () => {
  it("computes publish-to-shown lag over the 30 min and 24 h windows", () => {
    // Window membership is by when the item appeared (shownAt), not publish time.
    const items = [
      item("a", 2, 1),
      item("b", 4, 2),
      item("c", 10, 10),
      item("d", 25, 25),
      item("e", 200, 120),
      item("f", 500, 180),
    ];
    const report = freshnessReport(items, now);
    // 30m window (by appearance): a, b, c, d appear in the last 30 min.
    expect(report.last30m.n).toBe(4);
    expect(report.last30m.backlog).toBe(0);
    // Nearest-rank median over 4 values (2, 4, 10, 25 min): ceil(0.5*4)-1 = 1.
    expect(report.last30m.medianMs).toBe(4 * MIN);
    // Nearest-rank p95 over 4 values (2, 4, 10, 25 min): ceil(0.95*4)-1 = 3.
    expect(report.last30m.p95Ms).toBe(25 * MIN);
    // 24h window counts all six appearances; e (200 min) and f (500 min) are
    // both older than BACKLOG_MS, so they are backlog, not freshness evidence.
    expect(report.last24h.n).toBe(4);
    expect(report.last24h.backlog).toBe(2);
    expect(report.last24h.maxMs).toBe(25 * MIN);
    expect(report.basis).toBe("last24h");
    expect(report.goalMet).toBe(false);
  });

  it("counts first-poll backlog separately instead of skewing the median", () => {
    const report = freshnessReport([
      item("fresh1", 1),
      item("fresh2", 3),
      item("old1", 3 * 60),
      item("old2", 48 * 60),
    ], now);
    expect(report.last24h.n).toBe(2);
    expect(report.last24h.medianMs).toBe(1 * MIN);
    expect(report.last24h.p95Ms).toBe(3 * MIN);
    expect(report.last24h.backlog).toBe(2);
    expect(report.goalMet).toBe(true);
  });

  it("counts a row our own poll brought in up to OWN_POLL_MS (geo-p95)", () => {
    // The 30 min cut is for first-poll history from an outside trigger. A row
    // that arrived on our poll of its own feed waited on our cadence and our
    // pass, so a wait past 30 min is desk latency and is counted; a feed page
    // re-served for hours is history in bulk and stays backlog.
    const shown40 = item("own40", 40);
    shown40.ownPoll = true;
    const shown45 = item("outside45", 45);
    shown45.ownPoll = false;
    const report = freshnessReport([item("quick", 2), shown40, shown45], now);
    // quick and the 40 min own-poll row are inside a cutoff; the 45 min row
    // from an outside trigger is backlog.
    expect(report.all.n).toBe(2);
    expect(report.all.ownPoll).toBe(1);
    expect(report.all.backlog).toBe(1);
    expect(report.all.p95Ms).toBe(40 * MIN);
    const stalePage = item("own200", 200);
    stalePage.ownPoll = true;
    const capped = freshnessReport([item("quick", 2), stalePage], now);
    expect(capped.all.n).toBe(1);
    expect(capped.all.ownPoll).toBe(0);
    expect(capped.all.backlog).toBe(1);
    expect(OWN_POLL_MS).toBeGreaterThan(BACKLOG_MS);
    // Without the flag the same row is first-poll history, not lag.
    const withoutFlag = freshnessReport([item("quick", 2), shown45], now);
    expect(withoutFlag.all.n).toBe(1);
    expect(withoutFlag.all.ownPoll).toBe(0);
  });

  it("meets the 20 minute goal when p95 is under it (t2456u)", () => {
    const report = freshnessReport([item("a", 1), item("b", 2), item("c", 3)], now);
    expect(report.last30m.p95Ms).toBe(3 * MIN);
    expect(report.goalMet).toBe(true);
    expect(P95_GOAL_MS).toBe(20 * MIN);
    expect(report.p95GoalMs).toBe(1_200_000);
  });

  it("fails the goal only past 20 minutes, not past 5 (t2456u)", () => {
    const under = freshnessReport([item("a", 1), item("b", 6), item("c", 19)], now);
    expect(under.p95GoalMs).toBe(1_200_000);
    expect(under.goalMet).toBe(true);
    const over = freshnessReport([item("a", 1), item("b", 6), item("c", 21)], now);
    expect(over.last30m.p95Ms).toBe(21 * MIN);
    expect(over.goalMet).toBe(false);
  });

  it("counts items with no publish time separately, never drops them", () => {
    const report = freshnessReport([item("a", 2), item("b", null), item("c", null)], now);
    expect(report.last30m.n).toBe(1);
    expect(report.last30m.noPublish).toBe(2);
    expect(report.items).toBe(3);
    expect(report.noPublish).toBe(2);
  });

  it("ignores synthetic rows and clamps negative lag to zero", () => {
    const future = { ...item("z", 0), publishedAt: now + 60_000 };
    const report = freshnessReport([item("s", 1, 0, true), future], now);
    expect(report.items).toBe(1);
    expect(report.last30m.n).toBe(1);
    expect(report.last30m.maxMs).toBe(0);
  });

  it("does not count a future-dated feed stamp as news-to-map lag (geo-p95)", () => {
    // The feed says the row published an hour AFTER we first fetched it:
    // clock skew, not a slow map. Lag is measured from the fetch.
    const skewed: FreshnessItem = { id: "skew", publishedAt: now + 60 * MIN, fetchedAt: now - 2 * MIN, shownAt: now, synthetic: false };
    const report = freshnessReport([skewed], now);
    expect(report.last30m.n).toBe(1);
    expect(report.last30m.maxMs).toBe(2 * MIN);
    // A stamp a little ahead (inside the skew allowance) is still used as is.
    const tiny: FreshnessItem = { id: "tiny", publishedAt: now - MIN, fetchedAt: now - MIN - 30_000, shownAt: now, synthetic: false };
    expect(freshnessReport([tiny], now).last30m.maxMs).toBe(MIN);
  });

  it("reports nulls, not zeros, for an empty window", () => {
    const old = item("old", 3 * 60, 3 * 60);
    const report = freshnessReport([old], now);
    expect(report.last30m.n).toBe(0);
    expect(report.last30m.medianMs).toBeNull();
    expect(report.last30m.p95Ms).toBeNull();
    expect(report.last24h.n).toBe(0);
    expect(report.last24h.backlog).toBe(1);
  });

  it("measures fetch time minus availability, not an old publish stamp", () => {
    const fetchedAt = now;
    // Three hours old on the page, but it was not in the feed 90s ago.
    expect(availabilityAt(now - 3 * 60 * MIN, fetchedAt, now - 90_000)).toBe(now - 90_000);
    // Published after the previous poll: the stamp is when we could first fetch it.
    expect(availabilityAt(now - 20_000, fetchedAt, now - 90_000)).toBe(now - 20_000);
    // First page: the stamp is the story's age, not a moment we were late.
    expect(availabilityAt(now - 3 * 60 * MIN, fetchedAt, null)).toBeNull();
    // No stamp, but the row was absent last poll.
    expect(availabilityAt(null, fetchedAt, now - 90_000)).toBe(now - 90_000);
    // A stamp that leads the fetch by more than the skew allowance is not availability.
    expect(availabilityAt(now + 60 * MIN, fetchedAt, now - 90_000)).toBe(fetchedAt);

    const appeared: FreshnessItem = {
      id: "appeared",
      publishedAt: now - 3 * 60 * MIN,
      availableAt: now - 90_000,
      fetchedAt,
      shownAt: now,
      synthetic: false,
      shown: true,
      ownPoll: true,
    };
    // A page of stories already sitting there, own-poll, ages spread up to the
    // old 3 hour cap. That distribution's p95 is ~2.9 h if those ages count.
    const census: FreshnessItem[] = Array.from({ length: 100 }, (_, i) => ({
      id: `census-${i}`,
      publishedAt: now - Math.round(((i + 1) / 100) * 3 * 60 * MIN),
      availableAt: null,
      fetchedAt,
      shownAt: now,
      synthetic: false,
      shown: true,
      ownPoll: true,
    }));
    const report = freshnessReport([...census, appeared], now);
    expect(report.last24h.backlog).toBe(100);
    expect(report.last24h.n).toBe(1);
    expect(report.last24h.p95Ms).toBe(90_000);
    expect(report.last24h.p95Ms).toBeLessThan(5 * MIN);
  });

  it("formats a short line for the dashboard", () => {
    const report = freshnessReport([
      item("a", 2, 1),
      item("b", 4, 2),
      item("c", null),
    ], now);
    expect(formatLag(3 * MIN)).toBe("3m 00s");
    expect(formatLag(42_000)).toBe("42s");
    expect(formatLag(null)).toBe("--");
    const line = freshnessLine(report);
    expect(line).toContain("30m median 2m 00s");
    expect(line).toContain("1 no time");
  });
});

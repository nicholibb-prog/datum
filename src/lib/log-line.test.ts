import { afterEach, describe, expect, it, vi } from "vitest";

import { testForceDue, testRefreshDue, testRefreshFeed } from "@/lib/cache";
import type { Feed } from "@/lib/feeds";
import { METRICS_WINDOW_MS, isReasonCode, logLine, metricsEnabled, metricsLine, namedReason, p95 } from "@/lib/log-line";

const NOW = Date.parse("2026-11-26T12:00:00.000Z");

function feedFor(id: string): Feed {
  return {
    id,
    label: id,
    url: `https://log-${id}.test/rss`,
    outlet: id,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    intervalMs: 60_000,
    kind: "rss",
  };
}

function captured(spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  for (const call of spy.mock.calls) {
    const value = call[0];
    if (typeof value !== "string") continue;
    try {
      lines.push(JSON.parse(value) as Record<string, unknown>);
    } catch {
      // not a structured line
    }
  }
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("structured log line (G19)", () => {
  it("has exactly the documented keys, in order, with normalised values", () => {
    const line = logLine({
      kind: "refresh",
      feedId: "bbc-world",
      outcome: "ok",
      latencyMs: 12.6,
      rows: 7,
      error: null,
      now: NOW,
    });
    expect(Object.keys(line)).toEqual(["ts", "kind", "feedId", "outcome", "latencyMs", "rows", "error"]);
    expect(line).toEqual({
      ts: "2026-11-26T12:00:00.000Z",
      kind: "refresh",
      feedId: "bbc-world",
      outcome: "ok",
      latencyMs: 13,
      rows: 7,
      error: null,
    });
  });

  it("redacts a URL with a query token out of both the id and the error", () => {
    const line = logLine({
      kind: "refresh",
      feedId: "https://feeds.test/rss?token=SECRET-ID",
      outcome: "error",
      error: new Error("socket hang up calling https://feeds.test/rss?token=SECRET-TOKEN"),
      now: NOW,
    });
    expect(line.feedId).toBe("redacted-url");
    expect(line.error).toBe("network");
    expect(isReasonCode(line.error!)).toBe(true);
    const wire = JSON.stringify(line);
    expect(wire).not.toContain("SECRET");
    expect(wire).not.toContain("http");
    expect(wire).not.toContain("?token=");
  });

  it("names each upstream failure class, never the raw message", () => {
    expect(namedReason(new Error("timeout"))).toBe("timeout");
    expect(namedReason("429")).toBe("rate-limited");
    expect(namedReason("403")).toBe("blocked");
    expect(namedReason("empty body")).toBe("empty-body");
    expect(namedReason("unreadable body")).toBe("unreadable-body");
    expect(namedReason(new Error("500"))).toBe("server-error");
    expect(namedReason(new Error("getaddrinfo ENOTFOUND feeds.test"))).toBe("network");
    expect(namedReason(new Error("something odd at https://x.test/?key=SECRET"))).toBe("failed");
    expect(namedReason(null)).toBeNull();
  });

  it("logs one refresh line with outcome error and a named reason when a feed fails", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const timeout = new Error("aborted");
    timeout.name = "TimeoutError";
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw timeout;
    }));

    await testRefreshFeed(feedFor(`fail-${NOW}`), NOW);
    const lines = captured(spy).filter((line) => line.kind === "refresh");
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(Object.keys(line)).toEqual(["ts", "kind", "feedId", "outcome", "latencyMs", "rows", "error"]);
    expect(line.feedId).toBe(`fail-${NOW}`);
    expect(line.outcome).toBe("error");
    expect(line.error).toBe("timeout");
    expect(line.rows).toBe(0);
    expect(typeof line.latencyMs).toBe("number");
    expect(line.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("closes a poll cycle with one poll line that counts the failure", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("boom");
    }));
    testForceDue(NOW);
    await testRefreshDue(NOW);

    const polls = captured(spy).filter((line) => line.kind === "poll");
    expect(polls).toHaveLength(1);
    expect(polls[0]).toMatchObject({ feedId: null, outcome: "partial", error: "failed" });
  });
});

describe("optional --metrics line (G19)", () => {
  it("uses nearest-rank p95 and says null with no samples", () => {
    expect(p95([])).toBeNull();
    expect(p95([10])).toBe(10);
    expect(p95([10, 20])).toBe(20);
    expect(p95(Array.from({ length: 100 }, (_, index) => index + 1))).toBe(95);
    expect(p95([30, 10, 20])).toBe(30);
  });

  it("prints counts and p95 for the window", () => {
    const line = metricsLine({
      polls: 3,
      refreshes: 120,
      errors: 4,
      latencies: [100, 200, 300],
      windowMs: METRICS_WINDOW_MS,
      now: NOW,
    });
    expect(line).toEqual({
      ts: "2026-11-26T12:00:00.000Z",
      kind: "metrics",
      windowMs: 60_000,
      polls: 3,
      refreshes: 120,
      errors: 4,
      p95LatencyMs: 300,
    });
  });

  it("is off unless --metrics or DATUM_METRICS=1 is set", () => {
    expect(metricsEnabled([], {})).toBe(false);
    expect(metricsEnabled(["--metrics"], {})).toBe(true);
    expect(metricsEnabled([], { DATUM_METRICS: "1" })).toBe(true);
  });
});

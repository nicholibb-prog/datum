import { describe, expect, it } from "vitest";

import {
  BASE_BACKOFF_MS,
  beginHostFetch,
  finishHostFetch,
  hostDelayMs,
  noteHostBlock,
  parseRetryAfter,
  releaseHost,
} from "@/lib/host-backoff";

const NOW = Date.parse("2026-11-09T00:00:00.000Z");

describe("per-host feed backoff", () => {
  it("backs off one host exponentially and leaves other hosts alone", () => {
    const table = new Map();
    const first = noteHostBlock(undefined, NOW, null);
    expect(first.failures).toBe(1);
    expect(first.until - NOW).toBe(BASE_BACKOFF_MS);
    const second = noteHostBlock(first, NOW, null);
    expect(second.until - NOW).toBe(BASE_BACKOFF_MS * 2);

    finishHostFetch(table, "feeds.bbci.co.uk", 429, NOW, null);
    finishHostFetch(table, "feeds.bbci.co.uk", 403, NOW + 1, null);
    expect(hostDelayMs(table.get("feeds.bbci.co.uk"), NOW + 1)).toBeGreaterThan(BASE_BACKOFF_MS);
    expect(hostDelayMs(table.get("news.google.com"), NOW + 1)).toBe(0);

    const blocked = beginHostFetch(table, "feeds.bbci.co.uk", NOW + 1);
    const open = beginHostFetch(table, "news.google.com", NOW + 1);
    expect(blocked.proceed).toBe(false);
    expect(open).toEqual({ proceed: true });
    expect(table.get("feeds.bbci.co.uk")?.failures).toBe(2);
  });

  it("waits at least as long as Retry-After and still applies the exponential floor", () => {
    const waited = noteHostBlock(undefined, NOW, 5 * 60_000);
    expect(waited.until - NOW).toBe(5 * 60_000);
    const floored = noteHostBlock(undefined, NOW, 1_000);
    expect(floored.until - NOW).toBe(BASE_BACKOFF_MS);
    expect(parseRetryAfter("120", NOW)).toBe(120_000);
    expect(parseRetryAfter("Mon, 09 Nov 2026 00:02:00 GMT", NOW)).toBe(120_000);
    expect(parseRetryAfter("not-a-date", NOW)).toBeNull();
  });

  it("resets a host after a successful response so the next block starts at the base delay", () => {
    const table = new Map();
    finishHostFetch(table, "example.test", 429, NOW, null);
    finishHostFetch(table, "example.test", 200, NOW, null);
    expect(table.has("example.test")).toBe(false);
    finishHostFetch(table, "example.test", 429, NOW, null);
    expect(table.get("example.test")?.failures).toBe(1);
    expect(table.get("example.test")?.until).toBe(NOW + BASE_BACKOFF_MS);
  });

  it("holds one in-flight request per host until release", () => {
    const inflight = new Set<string>();
    const table = new Map();
    const first = beginHostFetch(table, "data.gdeltproject.org", NOW, inflight);
    const second = beginHostFetch(table, "data.gdeltproject.org", NOW, inflight);
    const other = beginHostFetch(table, "feeds.bbci.co.uk", NOW, inflight);
    expect(first).toEqual({ proceed: true });
    expect(second.proceed).toBe(false);
    if (!second.proceed) expect(second.retryAt).toBe(NOW + 400);
    expect(other).toEqual({ proceed: true });
    releaseHost(inflight, "data.gdeltproject.org");
    expect(beginHostFetch(table, "data.gdeltproject.org", NOW, inflight)).toEqual({ proceed: true });
  });
});

import { describe, expect, it } from "vitest";

import { feedTimeoutMs } from "@/lib/feeds";
import { feedHealthOk } from "@/lib/cache";
import { feedErrorNote, sourceLine, sourceLists } from "@/lib/feed-health";
import type { FeedHealth } from "@/lib/types";

describe("per-feed fetch budget (item 1)", () => {
  it("gives slow official and dataset feeds 20 s", () => {
    expect(feedTimeoutMs({ outletClass: "official" })).toBe(20_000);
    expect(feedTimeoutMs({ outletClass: "dataset" })).toBe(20_000);
  });

  it("keeps wires and local press on the short budget", () => {
    expect(feedTimeoutMs({ outletClass: "wire" })).toBe(12_000);
    expect(feedTimeoutMs({ outletClass: "local_press" })).toBe(12_000);
  });

  it("lets a feed override its own budget", () => {
    expect(feedTimeoutMs({ outletClass: "wire", timeoutMs: 30_000 })).toBe(30_000);
  });
});

describe("feed health keeps fresh content (item 175)", () => {
  const now = Date.parse("2026-11-22T12:00:00Z");
  const feed = { intervalMs: 30 * 60_000 };

  it("counts a feed with no error as ok", () => {
    expect(feedHealthOk({ fetchedAt: now - 1_000, error: null }, feed, now)).toBe(true);
  });

  it("keeps a feed ok when the last attempt timed out but its content is fresh", () => {
    expect(feedHealthOk({ fetchedAt: now - 2 * 60_000, error: "timeout" }, feed, now)).toBe(true);
  });

  it("marks a feed failed when the last success is older than the window", () => {
    expect(feedHealthOk({ fetchedAt: now - 3 * 60 * 60_000, error: "timeout" }, feed, now)).toBe(false);
  });

  it("marks a feed that never answered as failed", () => {
    expect(feedHealthOk(undefined, feed, now)).toBe(false);
    expect(feedHealthOk({ fetchedAt: null, error: "403" }, feed, now)).toBe(false);
  });
});

function feedHealth(over: Partial<FeedHealth> & { id: string }): FeedHealth {
  return { label: over.id, ok: true, error: null, fetchedAt: null, count: 0, ...over };
}

describe("source list names every failed feed (SPEC: a failed feed keeps its last items and is named)", () => {
  it("lists a feed whose last attempt errored even while its content is still fresh", () => {
    // feedHealthOk keeps a feed ok for 15 min after a timeout, so this is the
    // common 429/403 state: ok true, error "429". It used to land in "answered".
    const fresh429 = feedHealth({ id: "reuters", label: "Reuters", ok: true, error: "429", count: 7 });
    const clean = feedHealth({ id: "bbc", label: "BBC News", ok: true, error: null, count: 3 });
    const { failed, ok } = sourceLists([fresh429, clean]);
    expect(failed.map((feed) => feed.id)).toEqual(["reuters"]);
    expect(ok.map((feed) => feed.id)).toEqual(["bbc"]);
  });

  it("keeps a feed that never answered in the failed list and covers the registry exactly once", () => {
    const feeds = [
      feedHealth({ id: "never", ok: false, error: null }),
      feedHealth({ id: "stale", ok: false, error: "timeout", count: 2 }),
      feedHealth({ id: "fresh", ok: true, error: null, count: 9 }),
    ];
    const { failed, ok } = sourceLists(feeds);
    expect(failed.map((feed) => feed.id)).toEqual(["never", "stale"]);
    expect(ok.map((feed) => feed.id)).toEqual(["fresh"]);
    expect(failed.length + ok.length).toBe(feeds.length);
    expect(new Set([...failed, ...ok].map((feed) => feed.id)).size).toBe(feeds.length);
  });
});

describe("failed source copy explains the error and the kept items", () => {
  it("names 429 and 403 as backoff, not as a raw code or a non-answer", () => {
    expect(feedErrorNote("429")).toBe("rate limited (429); backing off");
    expect(feedErrorNote("403")).toBe("blocked (403); backing off");
    expect(feedErrorNote("timeout")).toBe("timed out");
    expect(feedErrorNote("503")).toBe("HTTP 503");
    expect(feedErrorNote(null)).toBe("no answer yet");
    expect(feedErrorNote("getaddrinfo ENOTFOUND")).toBe("getaddrinfo ENOTFOUND");
  });

  it("shows how many of a failed feed's last items are still on the desk", () => {
    expect(sourceLine(feedHealth({ id: "a", label: "Arab News", ok: false, error: "429", count: 12 }))).toBe(
      "Arab News · rate limited (429); backing off · 12 items kept",
    );
    expect(sourceLine(feedHealth({ id: "b", label: "MOFA", ok: false, error: "timeout", count: 1 }))).toBe(
      "MOFA · timed out · 1 item kept",
    );
    expect(sourceLine(feedHealth({ id: "c", label: "GDELT places", ok: false, error: null, count: 0 }))).toBe(
      "GDELT places · no answer yet",
    );
  });
});

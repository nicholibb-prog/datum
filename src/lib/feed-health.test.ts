import { describe, expect, it } from "vitest";

import { feedTimeoutMs } from "@/lib/feeds";
import { feedHealthOk } from "@/lib/cache";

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

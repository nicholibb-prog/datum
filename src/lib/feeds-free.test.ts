import { describe, expect, it } from "vitest";

import { FEEDS } from "@/lib/feeds";
import { FREE_FEEDS, freeFeedOk } from "@/lib/feeds-free";
import { freeFeeds } from "@/lib/feeds-free-registry";

describe("t2548 free sources", () => {
  it("adds only keyless, signup-free feeds the desk does not already poll", () => {
    expect(FREE_FEEDS.length).toBeGreaterThan(0);
    const registered = freeFeeds().map((feed) => feed.id);
    const before = FEEDS.filter((feed) => !registered.includes(feed.id));
    const ids = new Set(before.map((feed) => feed.id));
    const urls = new Set(before.map((feed) => feed.url));
    for (const feed of FREE_FEEDS) {
      expect(freeFeedOk(feed), `keyless ${feed.id}`).toBe(true);
      expect(ids.has(feed.id), `new id ${feed.id}`).toBe(false);
      expect(urls.has(feed.url), `new url ${feed.id}`).toBe(false);
      expect(feed.minutes).toBeGreaterThanOrEqual(10);
      expect(feed.minutes).toBeLessThanOrEqual(30);
    }
    for (const feed of FREE_FEEDS) expect(registered).toContain(feed.id);
  });

  it("never lists one address twice, whatever its id or trailing slash", () => {
    const seen = new Map<string, string>();
    for (const feed of FEEDS) {
      const url = new URL(feed.url);
      const key = `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}${url.search}`;
      expect(seen.get(key), `${feed.id} is the same address as ${seen.get(key)}`).toBeUndefined();
      seen.set(key, feed.id);
    }
    expect(FEEDS.length).toBeGreaterThan(110);
  });

  it("rejects a URL that carries a key or a signup token", () => {
    const base = { id: "x", label: "x", outlet: "x", outletCountry: null, outletClass: "local_press" as const, minutes: 20 };
    expect(freeFeedOk({ ...base, url: "https://a.example/rss?api_key=1" })).toBe(false);
    expect(freeFeedOk({ ...base, url: "https://a.example/rss" })).toBe(true);
  });
});

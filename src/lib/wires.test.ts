import { describe, expect, it } from "vitest";

import { FEEDS } from "@/lib/feeds";
import { listedDomain } from "@/lib/url";

describe("default wire feeds", () => {
  it("lists at least two public wire feeds, including AP and Reuters", () => {
    const wires = FEEDS.filter((feed) => feed.outletClass === "wire");
    expect(wires.length).toBeGreaterThanOrEqual(2);
    expect(wires.map((feed) => feed.outlet)).toEqual(expect.arrayContaining(["Associated Press", "Reuters"]));
    for (const feed of wires) {
      expect(feed.url.startsWith("https://")).toBe(true);
      expect(feed.layer).toBe("political");
    }
    const ap = wires.find((feed) => feed.outlet === "Associated Press");
    const reuters = wires.find((feed) => feed.outlet === "Reuters");
    expect(ap?.url).toContain("associatedpress");
    expect(reuters?.url).toContain("reuters.com");
    expect(listedDomain("https://apnews.com/article/example", "Associated Press")).toBe("apnews.com");
    expect(listedDomain("https://news.google.com/rss/articles/example?oc=5", "Reuters")).toBe("reuters.com");
    expect(listedDomain("https://news.google.com/rss/articles/example", "Some Blog")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { canonicalCached } from "@/lib/assemble";
import { canonicalUrl } from "@/lib/url";

/**
 * B9/48: `canonicalCached` memoises `canonicalUrl` (called 4-6 times per row
 * per build). It must return exactly what the uncached function returns, for
 * every raw URL, including one that canonicalises to itself and an empty one.
 */
describe("B9/48 cached canonical URL", () => {
  it("returns the same value as canonicalUrl, or the raw URL when there is none", () => {
    const raws = [
      "https://www.reuters.com/world/asia-pacific/story-2026-11-24/?utm_source=x#frag",
      "https://example.org/a",
      "http://EXAMPLE.org/b/",
      "",
    ];
    for (const raw of raws) {
      const expected = canonicalUrl(raw) || raw;
      expect(canonicalCached(raw)).toBe(expected);
      // A second call is the memoised one and still agrees.
      expect(canonicalCached(raw)).toBe(expected);
    }
  });
});

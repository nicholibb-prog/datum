import { describe, expect, it } from "vitest";

import { sanitizeTitle } from "@/lib/sanitize";

describe("sanitizeTitle", () => {
  it("decodes named and numeric entities instead of showing them", async () => {
    expect(sanitizeTitle("It&#8217;s Ukraine&nbsp;war")).toBe("It\u2019s Ukraine war");
    expect(sanitizeTitle("Rates &#x2014; and &mdash; cuts")).toBe("Rates \u2014 and \u2014 cuts");
    // Out of range references stay as written rather than throwing.
    expect(sanitizeTitle("Bad &#999999999; ref")).toBe("Bad &#999999999; ref");
  });

  it("drops bidi overrides that can reorder the rest of the line", async () => {
    expect(sanitizeTitle("Ceasefire \u202Eeurt si ehT")).toBe("Ceasefire eurt si ehT");
    expect(sanitizeTitle("plain")).toBe("plain");
  });

  it("drops bidi isolates and marks, which reorder a line just as overrides do", async () => {
    expect(sanitizeTitle("Ceasefire \u2067eurt si ehT\u2069")).toBe("Ceasefire eurt si ehT");
    expect(sanitizeTitle("abc\u2066def\u2068ghi\u2069jkl")).toBe("abcdefghijkl");
    expect(sanitizeTitle("abc\u200Edef\u200Fghi")).toBe("abcdefghi");
    expect(sanitizeTitle("abc\u061Cdef")).toBe("abcdef");
  });

  it("keeps genuine Arabic and Hebrew right-to-left text intact", async () => {
    // Removing the controls must not remove the letters that carry the text.
    const arabic = "غزة: مقتل خمسة في غارة";
    expect(sanitizeTitle(arabic)).toBe(arabic);
    expect(sanitizeTitle("\u2067غزة: مقتل خمسة في غارة\u2069")).toBe(arabic);
    const hebrew = "שלום עולם";
    expect(sanitizeTitle(hebrew)).toBe(hebrew);
    expect(sanitizeTitle("\u200Fשלום עולם\u200E")).toBe(hebrew);
  });

  it("decodes entities once, so double-encoded markup stays text", async () => {
    // A single pass turns &amp;lt; into &lt; and stops there; it must not run
    // the fresh &lt; through a second decode into a real "<".
    expect(sanitizeTitle("&amp;lt;script&amp;gt;")).toBe("&lt;script&gt;");
    expect(sanitizeTitle("&amp;amp;lt;")).toBe("&amp;lt;");
    expect(sanitizeTitle("&amp;#60;script&amp;#62;")).toBe("&#60;script&#62;");
  });

  it("cuts a 4k title at 400 characters without splitting a character", async () => {
    const long = `${"a".repeat(399)}\u{1f600}${"b".repeat(1000)}`;
    const cut = sanitizeTitle(long);
    expect(cut.length).toBeLessThanOrEqual(400);
    // The emoji straddles the cut, so the whole character is dropped, not half.
    expect(cut).toBe("a".repeat(399));
    expect(/[\uD800-\uDBFF]$/.test(cut)).toBe(false);
  });

  it("strips tags and control characters, keeping the text", async () => {
    expect(sanitizeTitle("<script>alert(1)</script> Kyiv   reports\nshelling")).toBe("alert(1) Kyiv reports shelling");
  });
});

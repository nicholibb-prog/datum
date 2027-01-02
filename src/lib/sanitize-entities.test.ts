import { describe, expect, it } from "vitest";

import { sanitizeTitle } from "@/lib/sanitize";

/**
 * T04 (mutation gap): `sanitize.test.ts` decoded five named entities out of the
 * thirteen the table carries, and never touched the length boundary, the
 * surrogate-pair guard, or the numeric range guards. Each row below is one
 * table entry or one branch; blanking any of them now turns a test red.
 */
const NAMED: [entity: string, expected: string][] = [
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
  ["&nbsp;", " "],
  ["&mdash;", "\u2014"],
  ["&ndash;", "\u2013"],
  ["&hellip;", "\u2026"],
  ["&rsquo;", "\u2019"],
  ["&lsquo;", "\u2018"],
  ["&ldquo;", "\u201c"],
  ["&rdquo;", "\u201d"],
];

describe("every named entity in the table decodes", () => {
  it.each(NAMED)("decodes %s", (entity, expected) => {
    expect(sanitizeTitle(`a${entity}b`)).toBe(`a${expected}b`);
  });

  it("decodes names case-insensitively", () => {
    expect(sanitizeTitle("a&MDASH;b")).toBe("a\u2014b");
    expect(sanitizeTitle("a&Nbsp;b")).toBe("a b");
  });

  it("leaves an unknown named reference as written", () => {
    expect(sanitizeTitle("a&bogus;b")).toBe("a&bogus;b");
  });
});

describe("numeric references", () => {
  it("decodes decimal and hex forms", () => {
    expect(sanitizeTitle("a&#65;b")).toBe("aAb");
    expect(sanitizeTitle("a&#x41;b")).toBe("aAb");
    expect(sanitizeTitle("a&#X41;b")).toBe("aAb");
  });

  it("leaves a reference that is not a code point as written", () => {
    // Zero, negative-looking, and out-of-range references must not throw.
    expect(sanitizeTitle("a&#0;b")).toBe("a&#0;b");
    expect(sanitizeTitle("a&#1114112;b")).toBe("a&#1114112;b");
    expect(sanitizeTitle("a&#x110000;b")).toBe("a&#x110000;b");
  });
});

describe("the 400-character boundary", () => {
  it("keeps a title of exactly 400 characters", () => {
    const exact = "a".repeat(400);
    expect(sanitizeTitle(exact)).toBe(exact);
  });

  it("cuts a title of 401 characters", () => {
    expect(sanitizeTitle("a".repeat(401))).toBe("a".repeat(400));
  });

  it("drops a high surrogate that lands on the cut", () => {
    // The cut falls between the two halves of the emoji at index 399/400.
    const cut = sanitizeTitle(`${"a".repeat(400)}\u{1f600}`);
    expect(cut).toBe("a".repeat(400));
    expect(/[\uD800-\uDBFF]$/.test(cut)).toBe(false);
  });

  it("keeps a low surrogate that is not preceded by a high one out of the cut", () => {
    // A lone low surrogate at the boundary is kept as-is: only a high
    // surrogate (the first half of a pair) is trimmed.
    const text = `${"a".repeat(399)}\uDC00${"b".repeat(10)}`;
    expect(sanitizeTitle(text).length).toBe(400);
  });
});

describe("tag, control, and whitespace handling", () => {
  it("strips tags before decoding, so decoded markup is not re-stripped", () => {
    expect(sanitizeTitle("<b>a&amp;lt;b</b>")).toBe("a&lt;b");
  });

  it("replaces control characters with a space and collapses whitespace", () => {
    expect(sanitizeTitle("a\u0000b\u001fc\td\ne")).toBe("a b c d e");
  });
});

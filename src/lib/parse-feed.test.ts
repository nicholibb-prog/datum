import { describe, expect, it } from "vitest";

import { parseFeedDocument, parseWhen } from "@/lib/parse-feed";

/** 2026-11-15T23:41:00Z -- the "now" a rail render would use. */
const NOW = Date.UTC(2026, 10, 15, 23, 41, 0);

describe("parseWhen future stamps", () => {
  it("clamps a Federal Register 00:00 UTC next-day stamp to now", () => {
    // The rail sorted this ahead of every live row because it is tomorrow.
    expect(parseWhen("2026-11-16T00:00:00Z", NOW)).toBe(new Date(NOW).toISOString());
  });

  it("clamps a day-only stamp in the future to now", () => {
    expect(parseWhen("2026-11-16", NOW)).toBe(new Date(NOW).toISOString());
  });

  it("clamps the IAEA dd-mm-yy form when it reads as tomorrow", () => {
    expect(parseWhen("26-11-16 00:00", NOW)).toBe(new Date(NOW).toISOString());
  });

  it("leaves past stamps untouched", () => {
    expect(parseWhen("2026-11-14T22:00:00Z", NOW)).toBe("2026-11-14T22:00:00.000Z");
  });

  it("keeps a stamp that equals now", () => {
    expect(parseWhen("2026-11-15T23:41:00Z", NOW)).toBe(new Date(NOW).toISOString());
  });

  it("still returns null for junk", () => {
    expect(parseWhen("not a date", NOW)).toBeNull();
    expect(parseWhen("", NOW)).toBeNull();
  });
});

describe("parseFeedDocument federal rows (t2390u)", () => {
  const feed = {
    id: "fedreg-presidential",
    name: "Federal Register",
    url: "https://www.federalregister.gov/api/v1/documents.json",
    outlet: "Federal Register",
    outletCountry: "USA",
    outletClass: "official",
    language: "en",
    layer: "official",
    kind: "federal",
  };
  const body = JSON.stringify({
    results: [
      {
        title: "Veterans Day, 2026",
        publication_date: "2026-11-16",
        html_url: "https://www.federalregister.gov/documents/2026/11/16/2026-23348/veterans-day-2026",
      },
    ],
  });

  it("drops a not-yet-published row instead of dating it now", () => {
    // The rail used to show this 16 Nov 00:00 UTC row as "just now" at 23:41.
    expect(parseFeedDocument(feed as never, body, NOW)).toHaveLength(0);
  });

  it("keeps the real publication time once the document is out", () => {
    const later = Date.parse("2026-11-16T01:00:00Z");
    const rows = parseFeedDocument(feed as never, body, later);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.seenAt).toBe("2026-11-16T00:00:00.000Z");
  });
});

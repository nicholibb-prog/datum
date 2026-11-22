import { describe, expect, it } from "vitest";

import { assemble } from "@/lib/assemble";
import type { RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-02T22:00:00.000Z");

function item(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: "2026-11-02T21:00:00.000Z",
    outlet: "BBC News",
    outletCountry: "GBR",
    outletClass: "broadcaster",
    language: "en",
    layer: "political",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
    ...overrides,
  };
}

describe("dedupe", () => {
  it("collapses the same path when tracking parameters differ", async () => {
    const events = await assemble(
      [
        item({
          title: "Ukraine and Russia discuss a grain corridor from Geneva",
          url: "https://www.bbc.co.uk/news/articles/grain?utm_source=rss&utm_medium=email",
        }),
        item({
          title: "Ukraine and Russia discuss a grain corridor from Geneva",
          url: "https://bbc.co.uk/news/articles/grain/",
          seenAt: "2026-11-02T20:00:00.000Z",
        }),
      ],
      [],
      NOW,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.url).toBe("https://bbc.co.uk/news/articles/grain");
  });

  it("keeps different death tolls as separate items", async () => {
    const events = await assemble(
      [
        item({
          title: "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says",
          url: "https://www.bbc.co.uk/news/articles/toll-26",
        }),
        item({
          title: "Russian bombing kills 2 people at Ukraine aid centre, Kyiv says",
          url: "https://www.bbc.co.uk/news/articles/toll-2",
          seenAt: "2026-11-02T20:30:00.000Z",
        }),
      ],
      [],
      NOW,
    );
    expect(events).toHaveLength(2);
  });

  it("merges near-duplicate headlines inside 36 hours and keeps the earlier title", async () => {
    const events = await assemble(
      [
        item({
          title: "Ukraine and Russia discuss a ceasefire along the eastern front",
          url: "https://www.bbc.co.uk/news/articles/cease-a",
          seenAt: "2026-11-02T18:00:00.000Z",
        }),
        item({
          title: "Ukraine and Russia discuss a ceasefire along the eastern front",
          url: "https://www.theguardian.com/world/2026/nov/02/ceasefire-front",
          outlet: "The Guardian",
          outletClass: "local_press",
          seenAt: "2026-11-02T19:00:00.000Z",
        }),
      ],
      [],
      NOW,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.outlet).toBe("BBC News");
    expect(events[0]?.sources).toHaveLength(2);
    expect(events[0]?.corroboration).toBe("multi");
  });

  it("does not treat unrelated headlines from the same hour as the same event", async () => {
    const events = await assemble(
      [
        item({
          title: "Russian bombing kills 24 people at a Ukrainian aid centre",
          url: "https://www.aljazeera.com/news/2026/11/2/aid-centre",
          outlet: "Al Jazeera",
          outletClass: "state_outlet",
          outletCountry: "QAT",
        }),
        item({
          title: "Teenager held in a basement near Kiev beaten with a shovel",
          url: "https://tass.com/society/2211881",
          outlet: "TASS",
          outletClass: "state_outlet",
          outletCountry: "RUS",
          seenAt: "2026-11-02T12:10:00.000Z",
        }),
      ],
      [],
      NOW,
    );
    const aid = events.find((event) => event.title.includes("aid centre"));
    expect(aid?.sources).toHaveLength(1);
    expect(aid?.mustSee).toBe(false);
    expect(aid?.themes).toContain("ukraine_russia");
  });

  it("has no per-day ceiling and still puts must-see rows first", async () => {
    const raw = Array.from({ length: 120 }, (_, index) =>
      item({
        title: `Kyiv reports Russian shelling at site ${index + 1}`,
        url: `https://www.bbc.co.uk/news/articles/site-${index + 1}`,
        seenAt: new Date(NOW - index * 60_000).toISOString(),
      }),
    );
    raw.push(
      item({
        title: "Notice of OFAC Sanctions Action",
        url: "https://www.federalregister.gov/documents/2026/11/01/2026-9/notice",
        outlet: "Federal Register",
        outletClass: "official",
        outletCountry: "USA",
        seenAt: "2026-11-01T12:00:00.000Z",
      }),
    );
    const events = (await assemble(raw, [], NOW)).filter((event) => event.layer === "political");
    // geo-t2397u: every anchored item reaches the rail; 100 was a ceiling, not a target.
    // t2397: the OFAC notice names no country and no desk, so READY.md #1
    // says it is not must-see; the 24 h rail carries the 120 Kyiv rows.
    expect(events).toHaveLength(120);
    expect(events.every((event) => event.layer === "political")).toBe(true);
    expect(events.some((event) => event.title.includes("OFAC"))).toBe(false);
    expect(events.filter((event) => !event.mustSee)).toHaveLength(120);
  });
});

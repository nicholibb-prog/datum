import { describe, expect, it } from "vitest";

import { assemble, buildDesk } from "@/lib/assemble";
import { DEPTH_WINDOW_MS, depthCount, depthPeers, inDepthWindow, mustSeeTier, type DepthSubject } from "@/lib/depth";
import type { RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-02T22:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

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

function subject(partial: Partial<DepthSubject> & Pick<DepthSubject, "id" | "seenAt">): DepthSubject {
  return {
    mentionedIso3: ["UKR"],
    countryIso3: "UKR",
    themes: ["ukraine_russia"],
    layer: "political",
    ...partial,
  };
}

describe("must-see depth shell", () => {
  it("counts only items inside the last 7 days toward depth", async () => {
    const recent = subject({ id: "recent", seenAt: new Date(NOW - 60 * 60 * 1000).toISOString() });
    const within = subject({ id: "within", seenAt: new Date(NOW - 3 * DAY).toISOString() });
    const stale = subject({ id: "stale", seenAt: new Date(NOW - DEPTH_WINDOW_MS - 1).toISOString() });
    const pool = [recent, within, stale];
    expect(inDepthWindow(new Date(NOW - DEPTH_WINDOW_MS).toISOString(), NOW)).toBe(true);
    expect(inDepthWindow(stale.seenAt, NOW)).toBe(false);
    expect(depthCount(recent, pool, NOW)).toBe(2);
    expect(depthCount(stale, pool, NOW)).toBe(0);
    expect(depthPeers(recent, pool, NOW).map((item) => item.id)).toEqual(["within"]);
    expect(mustSeeTier(true, stale, pool, NOW)).toBe(false);
  });

  it("requires a country or a theme before a material official title can be must-see", async () => {
    const title = "Notice of OFAC Sanctions Action";
    const url = "https://www.federalregister.gov/documents/2026/11/02/2026-00009/notice";
    const unanchored = await assemble(
      [item({ title, url, outlet: "Federal Register", outletClass: "official", outletCountry: null })],
      [],
      NOW,
    );
    expect(unanchored[0]?.mustSeeReasons).toContain("sanctions_package");
    expect(unanchored[0]?.mustSee).toBe(false);

    const publisherOnly = await assemble(
      [
        item({ title, url: "https://www.bbc.co.uk/news/articles/ofac-a", outletCountry: "USA" }),
        item({
          title,
          url: "https://www.theguardian.com/world/2026/nov/02/ofac-b",
          outlet: "The Guardian",
          outletClass: "local_press",
          outletCountry: "GBR",
        }),
      ],
      [],
      NOW,
    );
    expect(publisherOnly[0]?.corroboration).toBe("multi");
    expect(publisherOnly[0]?.countryIso3).toBeNull();
    expect(publisherOnly[0]?.themes).toEqual([]);
    expect(publisherOnly[0]?.mustSee).toBe(false);
  });

  it("seals a corroborated country match and a desk match inside the 7-day window", async () => {
    const country = await assemble(
      [
        item({
          title: "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says",
          url: "https://www.bbc.co.uk/news/articles/depth-country",
        }),
        item({
          title: "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says",
          url: "https://www.theguardian.com/world/2026/nov/02/depth-country",
          outlet: "The Guardian",
          outletClass: "local_press",
        }),
      ],
      [],
      NOW,
    );
    expect(country[0]?.mentionedIso3).toContain("UKR");
    expect(country[0]?.themes).toContain("ukraine_russia");
    expect(country[0]?.mustSee).toBe(true);

    const desk = await assemble(
      [
        item({
          title: "Bureau of Industry and Security issues an export control rule for NVIDIA chips",
          url: "https://www.federalregister.gov/documents/2026/11/02/2026-00008/chips",
          outlet: "Federal Register",
          outletClass: "official",
          outletCountry: "USA",
        }),
      ],
      [],
      NOW,
    );
    expect(desk[0]?.themes).toContain("semiconductors");
    expect(desk[0]?.mustSee).toBe(true);
  });

  it("keeps a 3-day desk item in the depth shell and drops an 8-day item", async () => {
    const built = await buildDesk(
      [
        item({
          title: "Ukraine and Russia discuss a ceasefire along the eastern front today",
          url: "https://www.bbc.co.uk/news/articles/depth-today",
          seenAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
        }),
        item({
          title: "Ukraine and Russia discuss a ceasefire along the southern front",
          url: "https://www.bbc.co.uk/news/articles/depth-3d",
          seenAt: new Date(NOW - 3 * DAY).toISOString(),
        }),
        item({
          title: "Ukraine and Russia discuss a ceasefire along the northern front",
          url: "https://www.bbc.co.uk/news/articles/depth-8d",
          seenAt: new Date(NOW - 8 * DAY).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    const titles = built.depth.map((event) => event.url);
    expect(titles).toContain("https://bbc.co.uk/news/articles/depth-today");
    expect(titles).toContain("https://bbc.co.uk/news/articles/depth-3d");
    expect(titles).not.toContain("https://bbc.co.uk/news/articles/depth-8d");
    expect(built.rail.map((event) => event.url)).not.toContain("https://bbc.co.uk/news/articles/depth-3d");
  });
});

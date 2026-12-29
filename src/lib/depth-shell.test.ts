import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { assemble, buildDesk } from "@/lib/assemble";
import { DEPTH_WINDOW_MS, depthCount, depthPeers, inDepthWindow, mustSeeTier, type DepthSubject } from "@/lib/depth";
import { DEPTH_LIST_MAX, depthList, listedDomains, pointCopy, regionRows, sourceHref, trapTabIndex } from "@/components/nest";
import type { EventSource, RawItem } from "@/lib/types";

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

describe("nest shell", () => {
  const nestSource = readFileSync(fileURLToPath(new URL("../components/nest.tsx", import.meta.url)), "utf8");

  it("traps Tab inside the dialog and wraps at both ends", () => {
    expect(trapTabIndex(0, 3, false)).toBe(1);
    expect(trapTabIndex(2, 3, false)).toBe(0);
    expect(trapTabIndex(0, 3, true)).toBe(2);
    expect(trapTabIndex(1, 3, true)).toBe(0);
    // Focus was outside the dialog (e.g. the rail): the trap pulls it back in.
    expect(trapTabIndex(-1, 3, false)).toBe(0);
    expect(trapTabIndex(-1, 3, true)).toBe(2);
    expect(trapTabIndex(0, 0, false)).toBe(-1);
    // The component has to be modal and has to own the Tab key.
    expect(nestSource).toMatch(/role="dialog"[^>]*aria-modal="true"/);
    expect(nestSource).toContain('event.key !== "Tab"');
    expect(nestSource).toContain("trapTabIndex(stops.indexOf(document.activeElement");
  });

  it("returns focus to the row that opened the shell when the stack empties", () => {
    // W09b: the opener must be recorded before the mount effect moves focus to
    // the Close button, and the unmount cleanup must put it back.
    const recorded = nestSource.indexOf("opener.current = active");
    const moved = nestSource.indexOf("backRef.current?.focus()");
    expect(recorded).toBeGreaterThan(-1);
    expect(moved).toBeGreaterThan(-1);
    expect(recorded).toBeLessThan(moved);
    expect(nestSource).toMatch(/return \(\) => \{[\s\S]*?target\.focus\(\)/);
    // A row that a poll or filter removed cannot take focus; the rail's search
    // field is the fallback, so closing never strands focus on <body>.
    expect(nestSource).toContain("target.isConnected");
    expect(nestSource).toMatch(/fallback[\s\S]*?fallback\.focus\(\)/);
    // Body is not a trigger: focusing it would leave the reader nowhere.
    expect(nestSource).toContain("active !== document.body");
  });

  it("never renders a source link with a non-http scheme", () => {    expect(sourceHref("javascript:alert(1)")).toBeNull();
    expect(sourceHref("data:text/html,<b>x</b>")).toBeNull();
    expect(sourceHref("//evil.example/story")).toBeNull();
    expect(sourceHref("not a url")).toBeNull();
    expect(sourceHref("https://www.bbc.co.uk/news/world-1")).toBe("https://bbc.co.uk/news/world-1");
  });

  it("counts the listed domains the seal gate counted, including wire links", () => {
    const stamp = "2026-11-02T21:00:00.000Z";
    const bbc: EventSource = { outlet: "BBC News", url: "https://www.bbc.co.uk/news/articles/a", seenAt: stamp, outletClass: "broadcaster" };
    const wire: EventSource = { outlet: "Reuters", url: "https://news.google.com/rss/articles/b", seenAt: stamp, outletClass: "wire" };
    const unlisted: EventSource = { outlet: "A Blog", url: "https://example.com/story", seenAt: stamp, outletClass: "local_press" };
    expect(listedDomains({ sources: [bbc, wire] })).toBe(2);
    expect(listedDomains({ sources: [bbc] })).toBe(1);
    expect(listedDomains({ sources: [unlisted] })).toBe(0);
  });

  it("marks the country the globe click named, and says when it has no row", () => {
    const events = [
      { countryIso3: "DEU", mentionedIso3: [], mustSee: true },
      { countryIso3: null, mentionedIso3: ["POL", "DEU"], mustSee: false },
      { countryIso3: "FRA", mentionedIso3: [], mustSee: false },
    ];
    const rows = regionRows(events, "Europe", "FRA");
    expect(rows[0]).toMatchObject({ iso: "DEU", count: 2, must: 1, focus: false });
    expect(rows.filter((row) => row.focus).map((row) => row.iso)).toEqual(["FRA"]);
    // A clicked country with no item in the window is not in the list at all,
    // so the shell has to say so instead of leaving the click unanswered.
    const missing = regionRows(events, "Europe", "ITA");
    expect(missing.some((row) => row.focus)).toBe(false);
    expect(missing.map((row) => row.iso)).not.toContain("ITA");
    expect(regionRows(events, "Africa", "FRA")).toEqual([]);
  });

  it("says how many depth peers the 24-row cap hides", () => {
    const peers = Array.from({ length: 30 }, (_, index) => `peer-${index}`);
    const capped = depthList(peers);
    expect(DEPTH_LIST_MAX).toBe(24);
    expect(capped.shown).toHaveLength(24);
    expect(capped.shown[0]).toBe("peer-0");
    expect(capped.hidden).toBe(6);
    expect(depthList(peers.slice(0, 3)).hidden).toBe(0);
  });

  it("never calls a dataset point missing, and never invents a place name", () => {
    expect(pointCopy({ lat: 50.1, lon: 14.4, locationName: "Prague" })).toBe("Place string: Prague");
    expect(pointCopy({ lat: 50.1, lon: 14.4, locationName: null })).toBe("Point on the globe. No place string.");
    expect(pointCopy({ lat: null, lon: null, locationName: null })).toBe(
      "No verified point. The country highlight is a name in the title.",
    );
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { EventCard, sameCard } from "@/components/event-card";
import { depthBrief, railBrief } from "@/lib/brief";
import { reportedByLabel } from "@/lib/corroboration";
import { formatStamp } from "@/lib/format";
import type { RailEntry } from "@/lib/rail-entry";
import {
  GLOBE_ALTITUDE,
  GLOBE_MAX_ALTITUDE,
  GLOBE_MIN_ALTITUDE,
  clampAltitude,
  globeAutoRotate,
  globeProxySize,
  globeView,
} from "@/lib/globe-motion";
import { emptyPanelReason, globeNote, sourceStatus } from "@/lib/rail-status";
import { isSeedMode, seedRawItems } from "@/lib/seed-fixture";
import { assemble } from "@/lib/assemble";
import { summarizeLocal } from "@/lib/okkin";
import type { EventSource } from "@/lib/types";

const NOW = Date.parse("2026-11-09T18:00:00.000Z");

function source(partial: Partial<EventSource> & Pick<EventSource, "outlet" | "url">): EventSource {
  return {
    seenAt: "2026-11-09T17:00:00.000Z",
    outletClass: "broadcaster",
    ...partial,
  };
}

describe("facts, empty states, and the optional summary", () => {
  it("counts distinct listed outlets, not source rows", async () => {
    const sources = [
      source({ outlet: "BBC News", url: "https://www.bbc.co.uk/news/a" }),
      source({ outlet: "BBC News", url: "https://www.bbc.co.uk/news/b" }),
      source({ outlet: "The Guardian", url: "https://www.theguardian.com/world/c" }),
    ];
    expect(reportedByLabel(sources)).toBe("Reported by 2 outlets");
    expect(reportedByLabel(sources.slice(0, 2))).toBe("Single listed source");
  });

  it("says why a panel is empty", async () => {
    expect(sourceStatus({ phase: "fetching", parsed: 0, pending: ["BBC News", "Reuters"], failed: [] })).toContain("Fetching BBC News, Reuters");
    expect(sourceStatus({
      phase: "settled",
      parsed: 0,
      pending: [],
      failed: [{ label: "Arab News", error: "403" }],
    })).toContain("Arab News (403)");
    expect(emptyPanelReason({
      windowCount: 4,
      visibleCount: 0,
      filtered: true,
      phase: "settled",
      parsed: 10,
      pending: [],
      failed: [],
    })).toContain("Zero rows match this desk");
    expect(emptyPanelReason({
      windowCount: 0,
      visibleCount: 0,
      filtered: false,
      phase: "settled",
      parsed: 12,
      pending: [],
      failed: [],
    })).toContain("None matched a desk or a material rule");
    expect(globeNote({ political: 0, marked: 0, phase: "fetching" })).toContain("still fetching");
  });

  it("turns the globe only when motion is allowed", async () => {
    expect(globeAutoRotate(false)).toBe(true);
    expect(globeAutoRotate(true)).toBe(false);
  });

  it("frames the globe at true scale: close enough to fill its slot, zoom bounded", async () => {
    // The regression a reader reported: altitude 2.45 rendered a marble in a big panel.
    expect(GLOBE_ALTITUDE).toBeLessThan(1.3);
    expect(GLOBE_ALTITUDE).toBeGreaterThanOrEqual(GLOBE_MIN_ALTITUDE);
    expect(globeView()).toEqual({ lat: 16, lng: 18, altitude: GLOBE_ALTITUDE });
    // The old start altitude (2.45) must still be reachable when zoomed out.
    expect(clampAltitude(2.45)).toBe(2.45);
    expect(clampAltitude(GLOBE_ALTITUDE)).toBe(GLOBE_ALTITUDE);
    expect(clampAltitude(0.2)).toBe(GLOBE_MIN_ALTITUDE);
    expect(clampAltitude(9)).toBe(GLOBE_MAX_ALTITUDE);
    expect(clampAltitude(Number.NaN)).toBe(GLOBE_ALTITUDE);
    expect(globeProxySize(650.6, 400.2)).toEqual({ width: 650, height: 400 });
    expect(globeProxySize(0, 0)).toEqual({ width: 200, height: 200 });
  });

  it("builds a factual depth brief and a rail count", async () => {
    const brief = depthBrief([
      { seenAt: "2026-11-08T00:00:00.000Z", mentionedIso3: ["UKR"], countryIso3: "UKR", themes: ["ukraine_russia"], corroboration: "multi" },
      { seenAt: "2026-11-09T00:00:00.000Z", mentionedIso3: ["RUS"], countryIso3: "UKR", themes: ["ukraine_russia"], corroboration: "single" },
    ]);
    expect(brief.peers).toBe(1);
    expect(brief.countries).toEqual(expect.arrayContaining(["UKR", "RUS"]));
    expect(brief.desks).toEqual(["ukraine_russia"]);
    expect(brief.multi).toBe(1);
    expect(railBrief([
      { layer: "political", mustSee: true, mentionedIso3: ["TUR"], countryIso3: "TUR" },
      { layer: "physical", mustSee: false, mentionedIso3: [], countryIso3: null },
    ])).toEqual({ political: 1, mustSee: 1, countries: 1 });
  });

  it("keeps the seed fixture off unless DATUM_SEED=1, and the fixture is not empty", async () => {
    expect(isSeedMode({})).toBe(false);
    expect(isSeedMode({ DATUM_SEED: "1" })).toBe(true);
    const events = await assemble(seedRawItems(NOW), [], NOW);
    expect(events.some((event) => event.layer === "political")).toBe(true);
    expect(events.some((event) => event.mustSee)).toBe(true);
    expect(events.some((event) => event.themes.includes("kushner_public"))).toBe(true);
    expect(events.some((event) => event.themes.includes("taiwan_strait"))).toBe(true);
    expect(events.some((event) => event.themes.includes("turkey_nato_black_sea"))).toBe(true);
  });

  it("summarizes only against 127.0.0.1 and reports a down daemon", async () => {
    const down = await summarizeLocal("headline", { OLLAMA_HOST: "127.0.0.1:11434" }, async () => {
      throw new Error("connect ECONNREFUSED");
    });
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.error).toContain("127.0.0.1");
    const refused = await summarizeLocal("headline", { OLLAMA_HOST: "https://example.com" });
    expect(refused.ok).toBe(false);
    const ok = await summarizeLocal("headline", { OLLAMA_HOST: "127.0.0.1:11434" }, async () => {
      return new Response(JSON.stringify({ response: "Two sentences." }), { status: 200 });
    });
    expect(ok).toEqual({ ok: true, text: "Two sentences." });
  });
});

function entry(partial: Partial<RailEntry> = {}): RailEntry {
  return {
    id: "e1",
    title: "Kyiv reports shelling",
    url: "https://www.reuters.com/world/a",
    seenAt: "2026-11-09T18:00:00.000Z",
    outlet: "Reuters",
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: "UKR",
    mentionedIso3: ["UKR"],
    themes: [],
    officialAnchor: false,
    corroboration: "multi",
    mustSee: true,
    mustSeeReasons: ["reported_fatalities"],
    sources: [
      source({ outlet: "Reuters", url: "https://www.reuters.com/world/a" }),
      source({ outlet: "BBC News", url: "https://www.bbc.co.uk/news/a", outletClass: "broadcaster" }),
    ],
    layer: "political",
    firstSeen: 0,
    when: "09 Nov, 18:00 UTC",
    whenLocal: "09 Nov, 11:00 GMT-7",
    by: "Reuters",
    ...partial,
  };
}

function render(event: RailEntry): string {
  return renderToStaticMarkup(createElement(EventCard, { event, fresh: false, onOpen: () => {} }));
}

describe("the event card states what is known", () => {
  it("prints the matched rule on the seal, and keeps further rules visible", async () => {
    const one = render(entry());
    expect(one).toContain('data-reason="reported_fatalities"');
    expect(one).toContain(">Fatalities reported<");
    expect(one).not.toContain(">Must see<");
    const two = render(entry({ mustSeeReasons: ["reported_fatalities", "cross_border_strike"] }));
    expect(two).toContain(">Fatalities reported<");
    expect(two).toContain("Cross-border strike");
  });

  it("names the row with its stamp, outlet and corroboration, not only the title", async () => {
    const html = render(entry());
    expect(html).not.toContain("aria-label");
    expect(html).toContain("Must see. ");
    expect(html).toContain("09 Nov, 18:00 UTC");
    expect(html).toContain("09 Nov, 11:00 GMT-7");
    expect(html).toContain("Reuters · Wire · Reported by 2 outlets");
  });

  it("renders the headline as text with its own direction", async () => {
    const rtl = render(entry({ title: "غزة: مقتل خمسة في غارة" }));
    expect(rtl).toContain('dir="auto"');
    expect(rtl).toContain("غزة: مقتل خمسة في غارة");
    const hostile = render(entry({ title: "<img src=x onerror=alert(1)> Ceasefire" }));
    expect(hostile).not.toContain("<img");
    expect(hostile).toContain("&lt;img");
  });

  it("labels both stamps and says when a stamp is unknown", async () => {
    expect(formatStamp("2026-11-09T18:00:00.000Z", "America/Denver")).toEqual({
      utc: "09 Nov, 18:00 UTC",
      local: "09 Nov, 11:00 GMT-7",
    });
    expect(formatStamp("", "America/Denver")).toEqual({ utc: "Time unknown", local: "" });
    expect(render(entry({ when: "Time unknown", whenLocal: "" }))).toContain("Time unknown");
  });

  it("re-renders a row whose class or source copy changed, not just its counts", async () => {
    const onOpen = () => {};
    const card = (event: RailEntry) => ({ event, fresh: false, onOpen });
    expect(sameCard(card(entry()), card(entry()))).toBe(true);
    expect(sameCard(card(entry()), card(entry({ outletClass: "official" })))).toBe(false);
    expect(sameCard(card(entry()), card(entry({ mustSeeReasons: ["cross_border_strike"] })))).toBe(false);
    // Two source rows in, two out, but the listed copy changes with the swap.
    const swapped = entry({
      sources: [
        source({ outlet: "Reuters", url: "https://www.reuters.com/world/a" }),
        source({ outlet: "Some Blog", url: "https://blog.example.org/post" }),
      ],
    });
    expect(reportedByLabel(swapped.sources)).toBe("Single listed source");
    expect(sameCard(card(entry()), card(swapped))).toBe(false);
  });
});

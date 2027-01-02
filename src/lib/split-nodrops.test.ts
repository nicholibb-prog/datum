import { describe, expect, it } from "vitest";

import { buildDesk } from "@/lib/assemble";
import { eventId } from "@/lib/drop-log";
import type { RawItem, Triage } from "@/lib/types";

const NOW = Date.parse("2026-11-15T18:00:00Z");

function raw(title: string, url: string, triage?: RawItem["triage"]): RawItem {
  return {
    title,
    url,
    seenAt: new Date(NOW - 60_000).toISOString(),
    outlet: "Test Wire",
    outletCountry: "USA",
    outletClass: "wire",
    language: "en",
    layer: "political",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
    triage,
  };
}

describe("no drops", () => {
  it("keeps a model verdict (DeepSeek or the local model) even when the model says geo=no", async () => {
    const items = [
      raw("Minister reached at home after the leak", "https://example.org/private-1", {
        geo: "no",
        category: "other",
        countries: [],
        summary: "Private item triaged by Okkin.",
        classified: true,
      }),
      raw("Parliament approves the 2027 budget", "https://example.org/cloud-1", {
        geo: "no",
        category: "government",
        countries: ["GBR"],
        summary: "Budget approved.",
        classified: true,
      }),
    ];
    const annotations = new Map<string, Triage>();
    for (const item of items) annotations.set(eventId(item.url), item.triage!);
    const desk = await buildDesk(items, [], NOW, undefined, undefined, annotations);
    const titles = desk.deskOf.map((event) => event.title);
    expect(titles).toContain("Minister reached at home after the leak");
    expect(titles).toContain("Parliament approves the 2027 budget");
    for (const event of desk.deskOf) {
      if (event.title.startsWith("Minister")) expect(event.classification).toBe("local");
      if (event.title.startsWith("Parliament")) expect(event.classification).toBe("local");
    }
    // Every row accounted for: shown + duplicates + rejected = ingested.
    expect(desk.ledger.reconciled).toBe(true);
    expect(desk.ledger.ingested).toBe(2);
    // The word rules place the budget vote; they cannot place the minister. The
    // model's "no" changes neither.
    expect(desk.ledger.rejected).toBe(1);
  });

  it("still rejects a rule-only verdict that says geo=no (legacy path)", async () => {
    const items = [
      raw("Sourdough bread recipe that never fails", "https://example.org/bread-1", {
        geo: "no",
        category: "other",
        countries: [],
        summary: "Recipe.",
        classified: false,
      }),
      raw("Parliament approves the 2027 budget", "https://example.org/cloud-2", {
        geo: "yes",
        category: "government",
        countries: ["GBR"],
        summary: "Budget approved.",
        classified: true,
      }),
    ];
    const desk = await buildDesk(items, [], NOW);
    expect(desk.ledger.ingested).toBe(2);
    expect(desk.ledger.rejected).toBe(1);
    expect(desk.ledger.records.some((record) => record.detail === "rejected" && record.title.startsWith("Sourdough"))).toBe(true);
    expect(desk.deskOf.map((event) => event.title)).toContain("Parliament approves the 2027 budget");
  });
});

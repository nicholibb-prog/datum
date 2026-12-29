import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";

import { Dashboard, PhysicalSection } from "@/components/dashboard";
import { EventCard } from "@/components/event-card";
import { Nest } from "@/components/nest";
import { RAIL_CAP, buildDesk, resetPermanent } from "@/lib/assemble";
import { matchDesks } from "@/lib/desks";
import { securityHeaders } from "@/lib/security-headers";
import type { RailEntry } from "@/lib/rail-entry";
import { CLASS_LABEL, type GeoEvent, type RawItem, type Snapshot } from "@/lib/types";

/**
 * D1/G1-G4: the contract matrix's executable half. Each test here owns one
 * SPEC clause that no single module test covered, or pins the written
 * resolution of SPEC:18 vs the old README 8-per-outlet promise.
 */
const NOW = Date.parse("2026-11-26T22:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function row(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: new Date(NOW - 30 * MINUTE).toISOString(),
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

function geo(over: Partial<GeoEvent> = {}): GeoEvent {
  return {
    id: "p1",
    title: "Russian bombing kills 26 people in Ukraine, Kyiv says",
    url: "https://www.bbc.co.uk/news/matrix-one",
    seenAt: new Date(NOW - HOUR).toISOString(),
    outlet: "BBC News",
    outletCountry: "GBR",
    outletClass: "broadcaster",
    language: "en",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: "UKR",
    mentionedIso3: ["UKR", "RUS"],
    themes: ["ukraine_russia"],
    officialAnchor: false,
    corroboration: "multi",
    mustSee: true,
    mustSeeReasons: ["reported_fatalities"],
    sources: [
      { outlet: "BBC News", url: "https://www.bbc.co.uk/news/matrix-one", seenAt: new Date(NOW - HOUR).toISOString(), outletClass: "broadcaster" },
      { outlet: "The Guardian", url: "https://www.theguardian.com/world/matrix-one", seenAt: new Date(NOW - HOUR).toISOString(), outletClass: "local_press" },
    ],
    layer: "political",
    firstSeen: NOW - HOUR,
    ...over,
  };
}

function entry(event: GeoEvent): RailEntry {
  return { ...event, when: "26 Nov, 21:00 UTC", whenLocal: "", by: event.outlet };
}

function text(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const snapshot = {
  events: [geo()],
  depth: [geo()],
  fetchedAt: NOW,
  stale: false,
  partial: false,
  revision: "matrix",
  feeds: [{ id: "bbc", label: "BBC World", ok: true, error: null, fetchedAt: NOW, count: 1 }],
  generatedAt: NOW,
  phase: "settled",
  parsed: 1,
  pending: [],
  synthetic: false,
  deskOf: [geo()],
  ledger: { ingested: 1, shown: 1, duplicates: 0, rejected: 0, splitKept: 0, reconciled: true },
  okkin: null,
  summaries: {},
} as unknown as Snapshot;

describe("no verdict language on any surface (SPEC.md:3,18,19)", () => {
  const forbidden = [
    /\bconfirmed\b/i,
    /\bconfirms\b/i,
    /\bverdict\b/i,
    /\blikely\b/i,
    /\bprobably\b/i,
    /\bcredible\b/i,
    /\bdebunked\b/i,
    /\branked\b/i,
    /\branking\b/i,
    /\btrust score\b/i,
    /\btone score\b/i,
    /\bgoldstein\b/i,
    /\bwe assess\b/i,
    /\bassessment\b/i,
  ];

  function surfaces(): { name: string; html: string }[] {
    const event = geo();
    const railEntry = entry(event);
    return [
      { name: "rail", html: renderToStaticMarkup(h(Dashboard, { initial: snapshot })) },
      { name: "card", html: renderToStaticMarkup(h(EventCard, { event: railEntry, fresh: false, onOpen: () => undefined })) },
      {
        name: "record",
        html: renderToStaticMarkup(
          h(Nest, {
            stack: [{ kind: "event", id: event.id }],
            events: [event],
            depth: [event],
            now: NOW,
            zone: "America/Denver",
            onPop: () => undefined,
            onPush: () => undefined,
          }),
        ),
      },
      {
        name: "depth",
        html: renderToStaticMarkup(
          h(Nest, {
            stack: [{ kind: "depth", id: event.id }],
            events: [event],
            depth: [event],
            now: NOW,
            zone: "America/Denver",
            onPop: () => undefined,
            onPush: () => undefined,
          }),
        ),
      },
      {
        name: "physical",
        html: renderToStaticMarkup(
          h(PhysicalSection, {
            entries: [entry(geo({ id: "q1", layer: "physical", title: "M 6.1 earthquake near Fiji", outlet: "USGS", outletClass: "dataset", mustSee: false, mustSeeReasons: [] }))],
            now: NOW,
            onOpen: () => undefined,
          }),
        ),
      },
    ];
  }

  it("prints facts and counts, never a judgement about the claim", () => {
    for (const { name, html } of surfaces()) {
      const body = text(html);
      // The two disclaimers are allowed to name the thing they refuse to do.
      const scanned = body.replace(/not a verdict/gi, " ");
      for (const pattern of forbidden) {
        expect(scanned, `${name} surface: ${pattern}`).not.toMatch(pattern);
      }
      expect(body).not.toContain("confirmed");
    }
    // The depth shell says what it is not, rather than leaving it implied.
    expect(text(surfaces().find((surface) => surface.name === "depth")!.html)).toContain("not a verdict");
  });
});

describe("no outlet ranking or per-outlet cap (SPEC.md:18)", () => {
  beforeEach(() => resetPermanent());

  it("prints the same structural label for every outlet class", () => {
    expect(Object.values(CLASS_LABEL).sort()).toEqual(["Broadcaster", "Dataset", "Official", "Press", "State", "Wire"]);
    const html = renderToStaticMarkup(
      h(EventCard, {
        event: entry(geo({ outletClass: "state_outlet", outlet: "TASS" })),
        fresh: false,
        onOpen: () => undefined,
      }),
    );
    expect(text(html)).toContain("TASS · State");
  });

  it("keeps every row from one prolific outlet inside the 100-row volume cap", async () => {
    const bbc = Array.from({ length: 9 }, (_, index) =>
      row({
        title: `Kyiv reports Russian shelling at grid site ${index + 1}`,
        url: `https://www.bbc.co.uk/news/matrix-outlet-${index + 1}`,
        seenAt: new Date(NOW - (index + 2) * MINUTE).toISOString(),
      }),
    );
    const tass = row({
      title: "Moscow says a new sanctions package targets Kyiv officials",
      url: "https://tass.ru/matrix-outlet-tass",
      outlet: "TASS",
      outletClass: "state_outlet",
      outletCountry: "RUS",
      seenAt: new Date(NOW - MINUTE).toISOString(),
    });
    const desk = await buildDesk([...bbc, tass], [], NOW);
    const rail = desk.rail.filter((event) => event.layer === "political");
    expect(RAIL_CAP).toBe(100);
    expect(rail).toHaveLength(10);
    // A state outlet is not sorted last or hidden: newest first, by time only.
    expect(rail[0]?.outlet).toBe("TASS");
    expect(rail.filter((event) => event.outlet === "BBC News")).toHaveLength(9);
    expect(desk.ledger.rail).toEqual({ cap: 100, kept: 10, held: 0 });
  });
});

describe("seal gate: official, two listed domains, or dataset only (SPEC.md:26)", () => {
  beforeEach(() => resetPermanent());

  const title = "Russian bombing kills 26 people in Ukraine, Kyiv says";

  it("does not seal a material title carried by one ordinary outlet", async () => {
    const desk = await buildDesk([row({ title, url: "https://www.bbc.co.uk/news/matrix-single" })], [], NOW);
    expect(desk.rail[0]?.mustSee).toBe(false);
  });

  it("seals the same title when two listed domains carry it", async () => {
    const desk = await buildDesk(
      [
        row({ title, url: "https://www.bbc.co.uk/news/matrix-two-a" }),
        row({
          title,
          url: "https://www.theguardian.com/world/matrix-two-b",
          outlet: "The Guardian",
          outletClass: "local_press",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail).toHaveLength(1);
    expect(desk.rail[0]?.mustSee).toBe(true);
    expect(desk.rail[0]?.corroboration).toBe("multi");
  });

  it("seals a material title from an official source that also names a place", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Notice of OFAC Sanctions Action on Russia",
          url: "https://www.federalregister.gov/documents/2026/11/26/matrix-ofac",
          outlet: "Federal Register",
          outletClass: "official",
          outletCountry: "USA",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]?.mustSee).toBe(true);
    expect(desk.rail[0]?.mustSeeReasons).toContain("sanctions_package");
  });

  it("seals a dataset alert without waiting for a second outlet", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "M 6.1 earthquake near Fiji",
          url: "https://earthquake.usgs.gov/earthquakes/eventpage/matrix-quake",
          outlet: "USGS",
          outletClass: "dataset",
          layer: "physical",
          datasetAlert: true,
          lat: -18.1,
          lon: 178.2,
        }),
      ],
      [],
      NOW,
    );
    const quake = desk.rail.find((event) => event.layer === "physical");
    expect(quake?.mustSee).toBe(true);
  });
});

describe("must-see 36 h keep vs the 24 h rail (SPEC.md:8)", () => {
  beforeEach(() => resetPermanent());

  function pair(title: string, tag: string, seenAt: string): RawItem[] {
    return [
      row({ title, url: `https://www.bbc.co.uk/news/matrix-${tag}-a`, seenAt }),
      row({ title, url: `https://www.theguardian.com/world/matrix-${tag}-b`, outlet: "The Guardian", outletClass: "local_press", seenAt }),
    ];
  }

  it("keeps a 35 h must-see row and drops a 37 h one from the rail", async () => {
    const fresh = "Russian bombing kills 26 people in Ukraine, Kyiv says";
    const stale = "Flood kills 40 people in Sudan as the army rescues residents";
    const desk = await buildDesk(
      [
        ...pair(fresh, "keep35", new Date(NOW - 35 * HOUR).toISOString()),
        ...pair(stale, "drop37", new Date(NOW - 37 * HOUR).toISOString()),
      ],
      [],
      NOW,
    );
    const titles = desk.rail.map((event) => event.title);
    expect(titles).toContain(fresh);
    expect(titles).not.toContain(stale);
    // Both remain in the 7-day depth shell; only the rail's keep window cut one.
    expect(desk.depth.map((event) => event.title)).toEqual(expect.arrayContaining([fresh, stale]));
  });
});

describe("stores only title, link, and time (SPEC.md:16,17)", () => {
  beforeEach(() => resetPermanent());

  it("drops feed descriptions and article bodies and leaves the headline byte-identical", async () => {
    const title = "Kyiv reports shelling as غزة buries five";
    const raw = {
      ...row({ title, url: "https://www.bbc.co.uk/news/matrix-store" }),
      description: "A feed description that must not be stored.",
      body: "An article body that must not be stored.",
    } as RawItem;
    const desk = await buildDesk([raw], [], NOW);
    const event = desk.rail[0]!;
    expect(event.title).toBe(title);
    expect(event.url).toContain("bbc.co.uk/news/matrix-store");
    expect(event.seenAt).toBe(raw.seenAt);
    expect(Object.keys(event)).not.toContain("description");
    expect(Object.keys(event)).not.toContain("body");
  });
});

describe("Kushner desk stays on the public record (SPEC.md:21)", () => {
  it("matches the public role and refuses family, addresses, and private life", () => {
    expect(matchDesks("Jared Kushner, envoy, discusses the Abraham Accords")).toContain("kushner_public");
    expect(matchDesks("Jared Kushner and Affinity Partners brief ministers")).toContain("kushner_public");
    expect(matchDesks("Jared Kushner and Ivanka Trump attend a family wedding")).not.toContain("kushner_public");
    expect(matchDesks("Jared Kushner's home address in Miami Beach")).not.toContain("kushner_public");
  });
});

describe("security headers and external links (SPEC.md:50,51)", () => {
  it("ships the four headers and only http(s) links with noopener noreferrer", () => {
    // SPEC:50 says the headers live in next.config.ts. They are built by
    // securityHeaders() and attached there, so assert the shipped header set
    // and that the config wires it — a raw grep of the file would break the
    // moment the values move into a typed module (R12).
    const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
    expect(config).toContain("securityHeaders");
    expect(config).toContain("headers()");
    const shipped = new Map(securityHeaders(false).map(({ key, value }) => [key.toLowerCase(), value]));
    for (const header of ["x-content-type-options", "referrer-policy", "permissions-policy", "x-frame-options"]) {
      expect(shipped.has(header), `${header} must be shipped`).toBe(true);
    }
    expect(shipped.get("x-frame-options")).toBe("DENY");
    expect(shipped.get("x-content-type-options")).toBe("nosniff");
    expect(shipped.get("referrer-policy")).toBe("no-referrer");
    const event = geo();
    const html = renderToStaticMarkup(
      h(Nest, {
        stack: [{ kind: "sources", id: event.id }],
        events: [event],
        depth: [event],
        now: NOW,
        zone: "America/Denver",
        onPop: () => undefined,
        onPush: () => undefined,
      }),
    );
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('href="https://bbc.co.uk/news/matrix-one"');

    const hostile = geo({
      sources: [{ outlet: "Some Blog", url: "javascript:alert(1)", seenAt: new Date(NOW - HOUR).toISOString(), outletClass: "local_press" }],
    });
    const unsafe = renderToStaticMarkup(
      h(Nest, {
        stack: [{ kind: "sources", id: hostile.id }],
        events: [hostile],
        depth: [hostile],
        now: NOW,
        zone: "America/Denver",
        onPop: () => undefined,
        onPush: () => undefined,
      }),
    );
    expect(unsafe).not.toContain("javascript:");
    expect(unsafe).toContain("No safe link");
  });
});

describe("run and port promises (README:14,23)", () => {
  it("allow-lists 127.0.0.1 for dev and defaults the server port to 43123", () => {
    const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
    expect(config).toMatch(/allowedDevOrigins:\s*\[[^\]]*"127\.0\.0\.1"/);
    const bind = readFileSync(new URL("../../scripts/next-bind.mjs", import.meta.url), "utf8");
    expect(bind).toContain("43123");
    expect(bind).toContain("process.env.PORT");
  });
});

describe("globe is a Natural Earth WGS84 sphere, not a tile map (SPEC.md:7)", () => {
  it("loads countries-110m through react-globe.gl and draws no tile layer", () => {
    const countries = readFileSync(new URL("./countries.ts", import.meta.url), "utf8");
    const view = readFileSync(new URL("../components/globe-view.tsx", import.meta.url), "utf8");
    expect(countries).toContain("world-atlas/countries-110m.json");
    expect(countries).toContain("topojson-client");
    // No ring reversal in the shape loader, so Antarctica keeps its winding.
    expect(countries).not.toMatch(/\.reverse\(\)/);
    expect(view).toContain('from "react-globe.gl"');
    expect(view).toContain("polygonsData={polygons}");
    expect(view).not.toMatch(/tile|mapbox|openstreetmap|arcgis/i);
    expect(view).not.toContain("backdrop-filter");
  });
});

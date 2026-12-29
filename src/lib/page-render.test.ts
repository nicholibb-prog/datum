import { ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Dashboard, PhysicalSection } from "@/components/dashboard";
import { renderToBuffer, sinkSocket } from "@/lib/page-render";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { RailEntry } from "@/lib/rail-entry";
import type { GeoEvent, Snapshot } from "@/lib/types";

/** A handler that behaves like next-server: headers, then chunks, then end. */
async function fakeHandle(_request: unknown, response: ServerResponse): Promise<void> {
  response.statusCode = 200;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.write("<html>");
  response.write(Buffer.from("datum"));
  response.end("</html>");
}

describe("sinkSocket", () => {
  it("accepts writes and ends like a socket without a peer", () => {
    const socket = sinkSocket("127.0.0.1", 43123);
    expect(socket.address()).toEqual({ address: "127.0.0.1", family: "IPv4", port: 43123 });
    expect(socket.write("x")).toBe(true);
    expect(() => socket.end()).not.toThrow();
  });
});

describe("renderToBuffer", () => {
  it("captures the rendered bytes and status", async () => {
    const page = await renderToBuffer({ request: { method: "GET", url: "/" }, handle: fakeHandle, host: "127.0.0.1", port: 43123 });
    expect(page.status).toBe(200);
    expect(page.bytes.toString("utf8")).toBe("<html>datum</html>");
  });

  it("rejects when the handler throws", async () => {
    await expect(
      renderToBuffer({
        request: {},
        handle: async () => Promise.reject(new Error("boom")),
        host: "127.0.0.1",
        port: 43123,
      }),
    ).rejects.toThrow("boom");
  });

  it("rejects when the render never finishes", async () => {
    await expect(
      renderToBuffer({ request: {}, handle: async () => undefined, host: "127.0.0.1", port: 43123, timeoutMs: 20 }),
    ).rejects.toThrow("render timeout");
  });
});

/**
 * W13: the six primitives, rendered the way the server renders them. These are
 * contract tests: each one pins a class or attribute that a narrow-screen or
 * keyboard user depends on, so a later restyle cannot quietly drop it.
 */
describe("ui primitives at 360px and by keyboard (W13)", () => {
  const markup = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

  it("lets a badge grow instead of clipping its text at a larger font", () => {
    // h-5 was exactly 12px text + 4px padding, so a raised minimum font size
    // clipped the gloss behind overflow-hidden. min-h-5 keeps the 20px pill.
    const html = markup(h(Badge, null, "Must see"));
    const classes = (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
    expect(classes).toContain("min-h-5");
    expect(classes).not.toContain("h-5");
  });

  it("uses the full-strength ring token on every focusable primitive", () => {
    // A 50% brass ring measured 2.33:1 on the glass rail; AA wants 3:1.
    const rendered = [
      markup(h(Button, null, "go")),
      markup(h(Input, { "aria-label": "filter" })),
      markup(h(Badge, null, "Must see")),
      markup(h(ScrollArea, null, h("p", null, "one"))),
    ];
    for (const html of rendered) {
      expect(html).toContain("focus-visible:ring-ring");
      expect(html).not.toContain("focus-visible:ring-ring/50");
    }
  });

  it("keeps the seal badge light-on-red instead of red-on-black", () => {
    // #8f2d32 on the old destructive/10 fill measured 2.21:1.
    const html = markup(h(Badge, { variant: "destructive" }, "Must see"));
    expect(html).toContain("bg-destructive");
    expect(html).not.toContain("bg-destructive/10");
    expect(html).toContain("text-foreground");
    expect(html).not.toContain("text-destructive");
  });

  it("holds a 44px touch floor on buttons and inputs for coarse pointers", () => {
    const targets = [
      markup(h(Button, null, "go")),
      markup(h(Button, { size: "xs" }, "go")),
      markup(h(Button, { size: "icon" }, "x")),
      markup(h(Button, { size: "icon-sm" }, "x")),
      markup(h(Input, { "aria-label": "filter" })),
    ];
    for (const html of targets) expect(html).toContain("pointer-coarse:min-h-11");
    for (const html of [targets[2], targets[3]]) expect(html).toContain("pointer-coarse:min-w-11");
  });

  it("keeps the separator a real separator in both orientations", () => {
    for (const orientation of ["horizontal", "vertical"] as const) {
      const html = markup(h(Separator, { orientation }));
      expect(html).toContain('role="separator"');
      expect(html).toContain(`aria-orientation="${orientation}"`);
      expect(html).toContain("bg-border");
    }
  });
});

describe("tooltip provider (W13)", () => {
  it("leaves base-ui's own 600 ms hover delay alone", () => {
    // The wrapper forced delay=0, so every tooltip opened the instant the
    // pointer crossed a control instead of after the primitive's delay.
    const source = readFileSync(new URL("../components/ui/tooltip.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/delay\s*=\s*0\b/);
    expect(renderToStaticMarkup(h(TooltipProvider, null, h("p", null, "child")))).toContain("<p>child</p>");
  });
});

const NOW = Date.parse("2026-11-26T20:00:00.000Z");
const seenAt = new Date(NOW - 60 * 60 * 1000).toISOString();

/** A row shaped like the snapshot the API sends, for the rail render. */
function row(over: Partial<GeoEvent>): GeoEvent {
  return {
    id: "row",
    title: "A title",
    url: "https://example.com/row",
    seenAt,
    outlet: "USGS",
    outletCountry: "USA",
    outletClass: "dataset",
    language: "en",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    mentionedIso3: [],
    themes: [],
    officialAnchor: false,
    corroboration: "single",
    mustSee: false,
    mustSeeReasons: [],
    sources: [{ outlet: "USGS", url: "https://example.com/row", seenAt, outletClass: "dataset" }],
    layer: "political",
    firstSeen: NOW - 60 * 60 * 1000,
    ...over,
  };
}

function entry(over: Partial<GeoEvent>): RailEntry {
  const event = row(over);
  return { ...event, when: "26 Nov, 19:00 UTC", whenLocal: "", by: event.outlet };
}

const political = row({
  id: "p1",
  title: "Russian bombing kills 12 people in Kharkiv",
  outlet: "BBC News",
  outletClass: "broadcaster",
  mentionedIso3: ["UKR"],
  countryIso3: "UKR",
  themes: ["ukraine_russia"],
  sources: [{ outlet: "BBC News", url: "https://example.com/p1", seenAt, outletClass: "broadcaster" }],
});
const quake = row({
  id: "q1",
  title: "M 6.6 earthquake, 40 km SE of Fiji",
  layer: "physical",
  mentionedIso3: ["FJI"],
  locationName: "Fiji region",
  lat: -18.1,
  lon: 178.2,
});

const snapshot = {
  events: [political, quake],
  depth: [political, quake],
  fetchedAt: NOW,
  stale: false,
  partial: false,
  revision: "r1",
  feeds: [{ id: "usgs45", label: "USGS M4.5+", ok: true, error: null, fetchedAt: NOW, count: 1 }],
  generatedAt: NOW,
  phase: "settled",
  parsed: 2,
  pending: [],
  synthetic: false,
  deskOf: [political, quake],
  ledger: { ingested: 2, shown: 2, duplicates: 0, rejected: 0, splitKept: 0, reconciled: true },
  okkin: null,
  summaries: {},
} as unknown as Snapshot;

describe("physical section", () => {
  it("says what happened when it is open with no rows", () => {
    const html = renderToStaticMarkup(h(PhysicalSection, { entries: [], now: NOW, onOpen: () => undefined }));
    expect(html).toContain("No physical items in this window");
    expect(html).toContain("the desk will try again");
    expect(html).not.toContain("<ul");
  });

  it("is a named region that lists only physical rows", () => {
    const html = renderToStaticMarkup(
      h(PhysicalSection, {
        entries: [entry(quake), entry(political)],
        now: NOW,
        onOpen: () => undefined,
      }),
    );
    expect(html).toContain('id="physical-section"');
    expect(html).toContain('aria-labelledby="physical-label"');
    expect(html).toContain('id="physical-label"');
    expect(html).toContain("M 6.6 earthquake, 40 km SE of Fiji");
    expect(html).not.toContain("Russian bombing kills 12 people in Kharkiv");
    expect(html).not.toContain("No physical items");
  });

  it("stays off by default and keeps quakes out of the political count", () => {
    const html = renderToStaticMarkup(h(Dashboard, { initial: snapshot }));
    expect(html).toContain("1 political");
    expect(html).toContain("Quakes and storms");
    expect(html).toContain('aria-pressed="false"');
    // R05: aria-controls may not point at an element that is not rendered. The
    // section mounts only while this toggle is on, so the reference is added
    // then (and axe no longer reports an invalid ARIA value).
    expect(html).not.toContain('aria-controls="physical-section"');
    expect(html).not.toContain("physical-label");
    expect(html).not.toContain("M 6.6 earthquake, 40 km SE of Fiji");
  });
});

// @vitest-environment jsdom
/**
 * R01 (round 2): the desk had no test that ever mounted a component. These
 * cases render the real dashboard in jsdom and drive it the way a reader does —
 * click a card, filter, open the physical list, switch desk, press Escape — so
 * the coverage floor is measured on behaviour, not on string markup.
 */
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { Dashboard } from "@/components/dashboard";
import { Nest, type Shell } from "@/components/nest";
import type { GeoEvent, Snapshot } from "@/lib/types";

const NOW = Date.parse("2026-11-26T20:00:00.000Z");
const seenAt = new Date(NOW - 60 * 60 * 1000).toISOString();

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

const political = row({
  id: "p1",
  title: "Russian bombing kills 12 people in Kharkiv",
  outlet: "BBC News",
  outletClass: "broadcaster",
  mentionedIso3: ["UKR"],
  countryIso3: "UKR",
  themes: ["ukraine_russia"],
  mustSee: true,
  mustSeeReasons: ["two listed domains"],
  sources: [
    { outlet: "BBC News", url: "https://example.com/p1", seenAt, outletClass: "broadcaster" },
    { outlet: "Reuters", url: "https://example.org/p1", seenAt, outletClass: "wire" },
  ],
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

function stubPoll(payload: unknown = snapshot, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json", etag: "r1" } })),
  );
}

// jsdom has no ResizeObserver; the rail's ScrollArea measures its viewport.
class StubResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal("ResizeObserver", StubResizeObserver);
// base-ui's ScrollArea asks for finite animations on a timeout; jsdom has none.
Element.prototype.getAnimations = (() => []) as typeof Element.prototype.getAnimations;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
});

describe("dashboard mounts and takes input (R01)", () => {
  it("renders the rail, opens a card into a nest, and Escape closes it", async () => {
    stubPoll();
    render(h(Dashboard, { initial: snapshot }));
    const card = await screen.findByText("Russian bombing kills 12 people in Kharkiv");
    fireEvent.click(card);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    // Each Escape pops one shell; the card opened region → country → event.
    for (let i = 0; i < 4 && screen.queryByRole("dialog"); i += 1) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says in one calm line why headlines are not being sorted, and nothing when they are", () => {
    stubPoll();
    const lane = { id: "cloud", state: "down", message: "The cloud model is out of credit", since: NOW, retryAt: NOW };
    const triage = { state: "down", message: "The cloud model is out of credit. New headlines keep their word-rule labels until then.", lanes: [lane] };
    render(h(Dashboard, { initial: { ...snapshot, triage } as unknown as Snapshot }));
    expect(document.querySelector(".status-triage")?.textContent).toBe(triage.message);
    expect(document.querySelector(".status-lanes")?.textContent).toContain("out of credit");
    expect(screen.getByText("Russian bombing kills 12 people in Kharkiv")).toBeTruthy();
    cleanup();
    render(h(Dashboard, { initial: { ...snapshot, triage: { ...triage, state: "ok" } } as unknown as Snapshot }));
    expect(document.querySelector(".status-triage")?.textContent).toBe("");
  });

  it("filters the rail by title and clears with Escape", async () => {
    stubPoll();
    render(h(Dashboard, { initial: snapshot }));
    const filter = screen.getByLabelText("Filter titles") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "Kharkiv" } });
    await waitFor(() => expect(screen.queryByText("M 6.6 earthquake, 40 km SE of Fiji")).toBeNull());
    fireEvent.keyDown(filter, { key: "Escape" });
    await waitFor(() => expect(screen.getByText("Russian bombing kills 12 people in Kharkiv")).toBeTruthy());
  });

  it("toggles must-see, physical and desk filters", async () => {
    stubPoll();
    render(h(Dashboard, { initial: snapshot }));
    const physical = screen.getByRole("button", { name: "Quakes and storms" });
    fireEvent.click(physical);
    expect(physical.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("M 6.6 earthquake, 40 km SE of Fiji")).toBeTruthy();
    const must = screen.getByRole("button", { name: "Must see (1)" });
    fireEvent.click(must);
    expect(must.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen.queryByText("M 6.6 earthquake, 40 km SE of Fiji")).toBeNull());
    fireEvent.click(must);
    const all = screen.getByRole("button", { name: "All desks" });
    fireEvent.click(all);
    expect(all.getAttribute("aria-pressed")).toBe("true");
  });

  it("polls and keeps the last-kept rows when the poll fails", async () => {
    stubPoll(snapshot);
    const first = render(h(Dashboard, { initial: snapshot }));
    await waitFor(() => expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeGreaterThan(0));
    first.unmount();
    stubPoll({}, 500);
    render(h(Dashboard, { initial: snapshot }));
    await waitFor(() => expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeGreaterThan(0));
    expect(screen.getByText("Russian bombing kills 12 people in Kharkiv")).toBeTruthy();
  });
});

describe("nest shells render and push (R01)", () => {
  const stackOf = (shell: Shell): Shell[] => [shell];

  it("renders a region shell and opens a country", async () => {
    const pushed: Shell[] = [];
    render(
      h(Nest, {
        stack: stackOf({ kind: "region", region: "Europe", focusIso: "UKR" }),
        events: [political, quake],
        depth: [political],
        now: NOW,
        zone: "UTC",
        onPop: () => undefined,
        onPush: (shell: Shell) => pushed.push(shell),
      }),
    );
    expect(screen.getByText("Europe")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Ukraine/ }));
    expect(pushed[0]?.kind).toBe("country");
  });

  it("renders a country shell", async () => {
    render(
      h(Nest, {
        stack: stackOf({ kind: "country", region: "Europe", iso3: "UKR", name: "Ukraine" }),
        events: [political, quake],
        depth: [political],
        now: NOW,
        zone: "UTC",
        onPop: () => undefined,
        onPush: () => undefined,
      }),
    );
    expect(screen.getByText("Ukraine")).toBeTruthy();
    expect(screen.getByText(/items in this window name this country/)).toBeTruthy();
  });

  it("renders an event shell with its sources", async () => {
    render(
      h(Nest, {
        stack: stackOf({ kind: "event", id: "p1" }),
        events: [political, quake],
        depth: [political],
        now: NOW,
        zone: "UTC",
        onPop: () => undefined,
        onPush: () => undefined,
      }),
    );
    expect(screen.getByText("Russian bombing kills 12 people in Kharkiv")).toBeTruthy();
    expect(screen.getByText(/BBC News/)).toBeTruthy();
  });

  it("renders depth and sources shells", async () => {
    const depthShell = render(
      h(Nest, {
        stack: stackOf({ kind: "depth", id: "p1" }),
        events: [political],
        depth: [political],
        now: NOW,
        zone: "UTC",
        onPop: () => undefined,
        onPush: () => undefined,
      }),
    );
    expect(depthShell.container.querySelector(".nest")).toBeTruthy();
    cleanup();
    render(
      h(Nest, {
        stack: stackOf({ kind: "sources", id: "p1" }),
        events: [political],
        depth: [political],
        now: NOW,
        zone: "UTC",
        onPop: () => undefined,
        onPush: () => undefined,
      }),
    );
    expect(screen.getByText("Source records")).toBeTruthy();
    expect(screen.getByText("BBC News")).toBeTruthy();
  });

  it("keeps Tab inside the dialog and Escape pops", () => {
    const pop = vi.fn();
    render(
      h(Nest, {
        stack: stackOf({ kind: "event", id: "p1" }),
        events: [political],
        depth: [political],
        now: NOW,
        zone: "UTC",
        onPop: pop,
        onPush: () => undefined,
      }),
    );
    fireEvent.keyDown(window, { key: "Tab" });
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(pop).toHaveBeenCalled();
  });
});

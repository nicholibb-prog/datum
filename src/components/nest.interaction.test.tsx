/**
 * R03 (G7 round 2): the shell/stack keyboard paths and the triage overlay.
 *
 * R02 proved the desk responds to a click and one Escape. These cases drive the
 * parts a keyboard reader lives in: the modal shell's Tab trap, one-level-at-a-
 * time Escape, focus return (including the row-is-gone fallback), the country
 * level inside a region, the depth cap copy, the source-link scheme gate, the
 * summarize (triage) overlay's four states, and the seal badge's two inputs
 * (a material rule vs a triage-only `geo: yes`).
 *
 * Every case mounts the shipping `<Dashboard />` through R02's harness; no
 * class names, no `container.querySelector`, no jest-dom matchers. The one
 * globe case drives the no-WebGL fallback list, which is the only globe surface
 * jsdom can reach (there is no canvas backend, so the sphere never loads).
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HARNESS_NOW, mountDashboard, seedSnapshot, setLocation, stubFetch } from "@/test/dom-harness";
import type { GeoEvent, RawItem } from "@/lib/types";

const KHARKIV = /Russian bombing kills 12 people in Kharkiv/;
const NAKOURA = /Israel and Lebanon hold border talks in Naqoura/;
const SUMMARY = /Summariz/;

/**
 * One non-sealed geopolitical row (R02's QUIET_ROW): it matches the Levant desk
 * and mentions two countries, so it is on the rail, but no material rule fires
 * and no seal gate is met. Used as the triage-only `geo: yes` row: the model
 * says geopolitics, the seal says nothing.
 */
const QUIET_ROW: RawItem = {
  title: "Israel and Lebanon hold border talks in Naqoura",
  url: "https://www.reuters.com/world/seed-naqoura",
  outlet: "Reuters",
  outletClass: "wire",
  seenAt: new Date(HARNESS_NOW - 30 * 60_000).toISOString(),
  outletCountry: null,
  language: "en",
  layer: "political",
  locationName: null,
  lat: null,
  lon: null,
  countryIso3: null,
  datasetAlert: false,
};

/** Distinct titles, one shared country (UKR), no material rule and no desk. */
const PEER_TOPICS = [
  "grain", "metro", "library", "harbor", "school", "clinic", "railway", "market", "museum", "stadium",
  "bridge", "tram", "bakery", "orchard", "theatre", "archive", "ferry", "canal", "tunnel", "plaza",
  "zoo", "choir", "bazaar", "mill", "quarry", "vineyard", "fountain", "gallery", "hostel", "lighthouse",
] as const;
const PEER_VERBS = ["repair", "delay", "opening", "census", "audit", "festival", "inspection", "renovation", "schedule", "budget"] as const;

/** 30 ordinary rows that share Ukraine with the Kharkiv record. */
function depthPeers(): RawItem[] {
  return PEER_TOPICS.map((topic, i) => ({
    title: `Ukraine ${topic} ${PEER_VERBS[i % PEER_VERBS.length]} ${i}`,
    url: `https://www.reuters.com/world/r03-peer-${i}`,
    outlet: `R03 Wire ${i}`,
    outletCountry: null,
    outletClass: "wire" as const,
    seenAt: new Date(HARNESS_NOW - 2 * 60 * 60_000 - i * 60_000).toISOString(),
    language: "en",
    layer: "political" as const,
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
  }));
}

function searchBox(): HTMLInputElement {
  return screen.getByRole("searchbox", { name: "Filter titles" }) as HTMLInputElement;
}

function card(name: RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

function queryCard(name: RegExp): HTMLElement | null {
  return screen.queryByRole("button", { name });
}

function rail(): HTMLElement {
  return screen.getByRole("complementary", { name: "Event rail" });
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Nested record" });
}

function queryDialog(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: "Nested record" });
}

/** Open a rail card and wait for the shell's focus effect to land. */
async function openCard(user: Awaited<ReturnType<typeof mountDashboard>>["user"], name: RegExp): Promise<HTMLElement> {
  await user.click(card(name));
  const shell = await screen.findByRole("dialog", { name: "Nested record" });
  await waitFor(() => expect(shell.contains(document.activeElement)).toBe(true));
  return shell;
}

/** A fetch that never answers until its AbortSignal fires, like a dead socket. */
function hangingFetch(): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
}

/** Answers `/api/summarize` from `answer`; the poll keeps answering 304. */
function stubSummary(answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): ReturnType<typeof stubFetch> {
  return stubFetch((input, init) => {
    if (String(input).includes("/api/summarize")) return answer(input, init);
    return Promise.resolve(new Response(null, { status: 304 }));
  });
}

beforeEach(() => {
  setLocation("/");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setLocation("/");
});

describe("shell focus trap", () => {
  it("opens aria-modal with focus already inside the dialog", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    const shell = await openCard(user, KHARKIV);

    expect(shell.getAttribute("aria-modal")).toBe("true");
    expect(shell.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("cycles Tab inside the dialog and never lands on the rail", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);
    const first = document.activeElement as HTMLElement;
    const visited: HTMLElement[] = [first];

    // Keep tabbing until focus returns to where it started. If the trap leaked,
    // activeElement would leave the dialog and this loop would fail first.
    for (let step = 0; step < 12; step += 1) {
      await user.tab();
      const active = document.activeElement as HTMLElement;
      expect(shell.contains(active)).toBe(true);
      expect(active).not.toBe(searchBox());
      expect(rail().contains(active)).toBe(false);
      if (active === first) break;
      visited.push(active);
    }

    expect(document.activeElement).toBe(first);
    // More than one stop, or "cycles" would be vacuously true.
    expect(visited.length).toBeGreaterThan(1);
  });

  it("wraps backwards with Shift+Tab and forwards again", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);
    const first = document.activeElement as HTMLElement;

    await user.tab({ shift: true });
    const last = document.activeElement as HTMLElement;
    expect(shell.contains(last)).toBe(true);
    expect(last).not.toBe(first);

    await user.tab();
    expect(document.activeElement).toBe(first);
  });
});

describe("escape and focus return", () => {
  it("pops one level per Escape instead of closing the whole stack", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    // region -> country -> record is three levels; Escape pops the top only.
    expect(within(shell).getByText("Shell 3 of 3")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(shell).getByRole("heading", { name: "Russia" })).toBeTruthy());
    expect(within(shell).getByText("Shell 2 of 2")).toBeTruthy();
    expect(within(shell).queryByRole("heading", { name: KHARKIV })).toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(shell).getByRole("heading", { name: "Europe" })).toBeTruthy());
    expect(within(shell).getByText("Shell 1 of 1")).toBeTruthy();
    expect(queryDialog()).not.toBeNull();
  });

  it("returns focus to the originating row when the last level closes", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const opener = card(KHARKIV);
    await openCard(user, KHARKIV);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog()).getByRole("heading", { name: "Russia" })).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog()).getByRole("heading", { name: "Europe" })).toBeTruthy());
    await user.keyboard("{Escape}");

    await waitFor(() => expect(queryDialog()).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it("falls back to the search field when the originating row is gone", async () => {
    stubFetch();
    const { user } = await mountDashboard({ extraRows: [QUIET_ROW] });
    await openCard(user, NAKOURA);
    // The modal is open, but the filter is still a state the desk owns; the
    // row is removed from the rail exactly as a poll or a filter would.
    fireEvent.change(searchBox(), { target: { value: "Taiwan" } });
    await waitFor(() => expect(queryCard(NAKOURA)).toBeNull());

    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog()).getByRole("heading", { name: "Lebanon" })).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog()).getByRole("heading", { name: "West Asia" })).toBeTruthy());
    await user.keyboard("{Escape}");

    await waitFor(() => expect(queryDialog()).toBeNull());
    expect(document.activeElement).toBe(searchBox());
  });
});

describe("nested country level and depth cap", () => {
  it("pushes a country level from a region row and pops back to level 1", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    // Drop to the region level, then walk in through a country row.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(shell).getByRole("heading", { name: "Russia" })).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(shell).getByRole("heading", { name: "Europe" })).toBeTruthy());

    await user.click(within(shell).getByRole("button", { name: /^Ukraine\s*\d+ · 1 must see$/ }));

    expect(within(shell).getByText("Shell 2 of 2")).toBeTruthy();
    expect(within(shell).getByRole("heading", { name: "Ukraine" })).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(shell).getByRole("heading", { name: "Europe" })).toBeTruthy());
    expect(within(shell).getByText("Shell 1 of 1")).toBeTruthy();
  });

  it("says the depth list is capped when more than 24 peers share the anchor", async () => {
    stubFetch();
    const { user } = await mountDashboard({ extraRows: depthPeers() });
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: "7-day depth" }));

    expect(within(shell).getByRole("heading", { name: "7-day depth" })).toBeTruthy();
    expect(within(shell).getByText("Showing the 24 most recent of 30.")).toBeTruthy();
  });
});

describe("wires side by side", () => {
  it("opens from the record with nine equal slots, and calls a story disputed only when a wire denies it", async () => {
    const base = await seedSnapshot();
    const target = base.events.find((event) => KHARKIV.test(event.title))!;
    const denial: GeoEvent = {
      ...target,
      id: "denial",
      title: "Russia denies bombing Kharkiv",
      outlet: "TASS",
      url: "https://tass.com/denial",
      sources: [{ outlet: "TASS", url: "https://tass.com/denial", seenAt: target.seenAt, outletClass: "state_outlet" }],
    };
    const events = [...base.events, denial];
    stubFetch();
    const { user } = await mountDashboard({ events, depth: events, deskOf: events });
    const shell = await openCard(user, KHARKIV);
    const sentence = "Disputed: TASS carries a denial of what BBC News reports.";
    expect(within(shell).getByText(sentence)).toBeTruthy();

    await user.click(within(shell).getByRole("button", { name: "Wires side by side (1 of 9)" }));

    expect(within(shell).getByText(sentence)).toBeTruthy();
    const slots = within(shell).getAllByRole("listitem").map((slot) => slot.textContent ?? "");
    expect(slots).toHaveLength(9);
    expect(slots.filter((slot) => slot.endsWith("Silent"))).toHaveLength(7);
    expect(slots.find((slot) => slot.startsWith("TASS"))).toMatch(/Russia denies bombing Kharkiv.*Denial/);
    expect(slots.find((slot) => slot.startsWith("BBC News"))).not.toContain("Denial");
  });

  it("says nothing about a dispute when no wire denies the story", async () => {
    stubFetch();
    const { user } = await mountDashboard({});
    const shell = await openCard(user, KHARKIV);
    await user.click(within(shell).getByRole("button", { name: "Wires side by side (1 of 9)" }));
    expect(within(shell).queryByText(/Disputed/)).toBeNull();
  });
});

describe("source links", () => {
  it("renders only http(s) sources as links and a javascript: source as text", async () => {
    const base = await seedSnapshot();
    const target = base.events.find((event) => KHARKIV.test(event.title))!;
    const unsafe: GeoEvent["sources"][number] = {
      outlet: "Unsafe Feed",
      url: "javascript:alert('r03')",
      seenAt: target.seenAt,
      outletClass: "wire",
    };
    const events = base.events.map((event) =>
      event.id === target.id ? { ...event, sources: [...event.sources, unsafe] } : event,
    );
    stubFetch();
    const { user } = await mountDashboard({ events, depth: events, deskOf: events });
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: "Source records" }));

    const links = within(shell).getAllByRole("link");
    expect(links.length).toBe(target.sources.length);
    for (const link of links) {
      expect(link.getAttribute("href")?.startsWith("https://")).toBe(true);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
      expect(link.getAttribute("href")?.toLowerCase().startsWith("javascript:")).toBe(false);
    }
    expect(within(shell).getByText("Unsafe Feed")).toBeTruthy();
    expect(within(shell).getByText("No safe link. The stored address is not http(s).")).toBeTruthy();
  });
});

describe("triage overlay (summarize)", () => {
  it("starts idle: enabled, not busy, no pending line", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    const button = within(shell).getByRole("button", { name: SUMMARY }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-busy")).toBe("false");
    expect(within(shell).queryByText(/Asking Ollama/)).toBeNull();
    expect(within(shell).queryByText(/did not answer/)).toBeNull();
  });

  it("shows the pending state while the local model is thinking", async () => {
    stubSummary(hangingFetch());
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: SUMMARY }));

    const busy = within(shell).getByRole("button", { name: /Summarizing on this machine/ }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(within(shell).getByRole("status").textContent).toMatch(/Asking Ollama at 127\.0\.0\.1:11434/);
  });

  it("shows the finished summary and closes on Escape with focus back on the opener", async () => {
    stubSummary(() => Promise.resolve(Response.json({ text: "The desk read two lines." })));
    const { user } = await mountDashboard();
    const opener = card(KHARKIV);
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: SUMMARY }));

    expect(await within(shell).findByText("The desk read two lines.")).toBeTruthy();
    const done = within(shell).getByRole("button", { name: SUMMARY }) as HTMLButtonElement;
    expect(done.disabled).toBe(false);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog()).getByRole("heading", { name: "Russia" })).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(dialog()).getByRole("heading", { name: "Europe" })).toBeTruthy());
    await user.keyboard("{Escape}");

    await waitFor(() => expect(queryDialog()).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it("shows the named failure, not a fabricated cause", async () => {
    stubSummary(() => Promise.resolve(Response.json({ error: "The summarizer is busy. Try again in a moment." }, { status: 429 })));
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: SUMMARY }));

    expect(await within(shell).findByText("The summarizer is busy. Try again in a moment.")).toBeTruthy();
    expect(within(shell).queryByText(/Ollama is not running/)).toBeNull();
  });

  it("names the HTTP status when the body carries no error", async () => {
    stubSummary(() => Promise.resolve(new Response("", { status: 500 })));
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: SUMMARY }));

    expect(await within(shell).findByText(/did not answer \(HTTP 500\)\. The feed is unaffected\./)).toBeTruthy();
  });
});

describe("seal badge", () => {
  it("shows the seal and its rule gloss in the accessible name of a sealed row", async () => {
    stubFetch();
    await mountDashboard();

    const sealed = card(/^Must see\..*Russian bombing kills 12 people in Kharkiv/);
    expect(sealed.textContent).toContain("Fatalities reported");
    expect(sealed.getAttribute("data-must-see")).toBe("1");
  });

  it("does not seal a row whose only input is a triage geo: yes", async () => {
    const base = await seedSnapshot([QUIET_ROW]);
    const events = base.events.map((event) =>
      QUIET_ROW.title === event.title ? { ...event, geo: "yes" as const, classification: "deepseek" as const } : event,
    );
    stubFetch();
    await mountDashboard({ events, depth: events, deskOf: events });

    const triaged = card(NAKOURA);
    expect(triaged.textContent).not.toContain("Must see");
    expect(triaged.getAttribute("data-must-see")).toBeNull();
    // The sealed Kharkiv row is the control: the badge is present there.
    expect(card(/^Must see\..*Russian bombing kills 12 people in Kharkiv/)).toBeTruthy();
  });
});

describe("empty country inside a region", () => {
  it("names a country that has no row instead of claiming no verified point", async () => {
    setLocation(`/#nest=${encodeURIComponent(JSON.stringify([{ kind: "region", region: "Europe", focusIso: "FRA" }]))}`);
    stubFetch();
    await mountDashboard();

    const shell = await screen.findByRole("dialog", { name: "Nested record" });
    expect(within(shell).getByRole("heading", { name: "Europe" })).toBeTruthy();
    expect(within(shell).getByText("France is not named in the current window.")).toBeTruthy();
    expect(within(shell).queryByText(/No verified point/)).toBeNull();
    // The region still lists the countries it does have.
    expect(within(shell).getByRole("button", { name: /^Ukraine\s*\d+/ })).toBeTruthy();
  });
});

describe("shell close button and empty levels", () => {
  it("pops one level from the Close shell button without closing the stack", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const shell = await openCard(user, KHARKIV);

    await user.click(within(shell).getByRole("button", { name: "Close shell" }));

    expect(within(shell).getByRole("heading", { name: "Russia" })).toBeTruthy();
    expect(within(shell).getByText("Shell 2 of 2")).toBeTruthy();
    expect(queryDialog()).not.toBeNull();
  });

  it("says there are no peers when the depth shell is empty", async () => {
    stubFetch();
    const { user } = await mountDashboard({ extraRows: [QUIET_ROW] });
    const shell = await openCard(user, NAKOURA);

    await user.click(within(shell).getByRole("button", { name: "7-day depth" }));

    expect(within(shell).getByRole("heading", { name: "7-day depth" })).toBeTruthy();
    expect(within(shell).getByText("No other item in the last 7 days shares a country or a desk.")).toBeTruthy();
  });

  it("says a region has no named countries instead of painting an empty list", async () => {
    setLocation(`/#nest=${encodeURIComponent(JSON.stringify([{ kind: "region", region: "Polar" }]))}`);
    stubFetch();
    await mountDashboard();

    const shell = await screen.findByRole("dialog", { name: "Nested record" });
    expect(within(shell).getByRole("heading", { name: "Polar" })).toBeTruthy();
    expect(within(shell).getByText("No listed item names a country in this region.")).toBeTruthy();
  });

  it("says a country level has nothing in the window", async () => {
    setLocation(
      `/#nest=${encodeURIComponent(JSON.stringify([{ kind: "country", region: "Europe", iso3: "FRA", name: "France" }]))}`,
    );
    stubFetch();
    await mountDashboard();

    const shell = await screen.findByRole("dialog", { name: "Nested record" });
    expect(within(shell).getByRole("heading", { name: "France" })).toBeTruthy();
    expect(within(shell).getByText("Nothing in the window.")).toBeTruthy();
  });
});

describe("globe fallback (no canvas)", () => {
  it("lists marked countries and opens the country level from the keyboard list", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    // G15: the globe is a deferred chunk, so the fallback arrives after the
    // rail's first paint; give the lazy module time to resolve.
    const fallback = await screen.findByRole("group", { name: "Country highlights without a sphere" }, { timeout: 4000 });
    expect(within(fallback).getByText(/This browser has no WebGL/)).toBeTruthy();

    await user.click(within(fallback).getByRole("button", { name: /^Ukraine · must see$/ }));

    const shell = await screen.findByRole("dialog", { name: "Nested record" });
    expect(within(shell).getByRole("heading", { name: "Ukraine" })).toBeTruthy();
    expect(within(shell).getByText("Shell 2 of 2")).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(within(shell).getByRole("heading", { name: "Europe" })).toBeTruthy());
    const current = within(shell).getByRole("button", { name: /^Ukraine\s*\d+/ });
    expect(current.getAttribute("aria-current")).toBe("true");
  });
});

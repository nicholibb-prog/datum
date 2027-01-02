/**
 * R02 (G7): the first real DOM interactions on the desk.
 *
 * `renderToStaticMarkup` proved the markup exists; none of the 585 tests ever
 * clicked, typed or pressed a key. Each case below drives the shipping
 * `<Dashboard />` in jsdom through `@testing-library/react` and asserts what a
 * person would see: which rows are on the rail, what the address bar says,
 * which shell is open, where focus went, what the live region announced.
 *
 * No class names, no `container.querySelector`, no jest-dom matchers (the
 * package is not installed); role, name, text and value only.
 */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HARNESS_NOW, mountDashboard, setLocation, stubFetch } from "@/test/dom-harness";
import type { RawItem } from "@/lib/types";

const KHARKIV = /Russian bombing kills 12 people in Kharkiv/;
const TAIWAN = /Taiwan Strait PLA drills near Taipei/;
const NAKOURA = /Israel and Lebanon hold border talks in Naqoura/;
const QUAKE = /M 6\.6 earthquake, 40 km SE of Fiji/;
const UKRAINE_DESK = /Ukraine–Russia/;

/**
 * A geopolitical row the seed fixture does not carry: it matches a desk but no
 * material rule and has one outlet, so it is on the rail and is not must-see.
 * Without it the seed is 100% sealed and a must-see filter would prove nothing.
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

function searchBox(): HTMLInputElement {
  return screen.getByRole("searchbox", { name: "Filter titles" }) as HTMLInputElement;
}

function card(name: RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

function queryCard(name: RegExp): HTMLElement | null {
  return screen.queryByRole("button", { name });
}

/** The toolbar toggle. Card names also start with "Must see.", so anchor the count. */
function mustSeeToggle(): HTMLElement {
  return screen.getByRole("button", { name: /^Must see \(\d+\)$/ });
}

/** The rail is the named complementary landmark, not a class lookup. */
function rail(): HTMLElement {
  return screen.getByRole("complementary", { name: "Event rail" });
}

/**
 * Drives the poll loop past its three-miss threshold (5 s between misses).
 * Deliberately synchronous after the clock moves: `waitFor`/`findBy*` cannot
 * see vitest's fake clock (RTL 10 detects Jest's timers only), so the state is
 * flushed inside `act` instead.
 */
async function goOffline(): Promise<HTMLElement> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_500);
  });
  return screen.getByRole("button", { name: "Retry now" });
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

describe("filter", () => {
  it("narrows the rail to titles that match what was typed", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    await user.type(searchBox(), "Taiwan");

    expect(await screen.findByRole("button", { name: TAIWAN })).toBeTruthy();
    await waitFor(() => expect(queryCard(KHARKIV)).toBeNull());
    expect(within(rail()).queryByRole("button", { name: KHARKIV })).toBeNull();
    expect(screen.getByText(/1 political · filtered “Taiwan”/)).toBeTruthy();
  });

  it("writes the first keystroke to ?q=, not the second", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    await user.type(searchBox(), "T");
    await waitFor(() => expect(window.location.search).toBe("?q=T"));

    await user.type(searchBox(), "aiwan");
    await waitFor(() => expect(window.location.search).toBe("?q=Taiwan"));
  });

  it("clears the filter, the rail and the ?q= param on Escape", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    await user.type(searchBox(), "Taiwan");
    await waitFor(() => expect(window.location.search).toBe("?q=Taiwan"));

    await user.keyboard("{Escape}");

    expect(searchBox().value).toBe("");
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(await screen.findByRole("button", { name: KHARKIV })).toBeTruthy();
  });
});

describe("desk chips", () => {
  it("switches the desk and narrows the rail to that desk", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const chip = screen.getByRole("button", { name: UKRAINE_DESK });
    expect(chip.getAttribute("aria-pressed")).toBe("false");

    await user.click(chip);

    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByRole("button", { name: KHARKIV })).toBeTruthy();
    await waitFor(() => expect(queryCard(TAIWAN)).toBeNull());
    await waitFor(() => expect(window.location.search).toBe("?desk=ukraine_russia"));
  });

  it("releases the desk back to all desks when the pressed chip is pressed again", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const chip = screen.getByRole("button", { name: UKRAINE_DESK });

    await user.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    await user.click(chip);

    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(await screen.findByRole("button", { name: TAIWAN })).toBeTruthy();
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("keeps the desk across a remount restored from the URL", async () => {
    stubFetch();
    const first = await mountDashboard();
    await first.user.click(screen.getByRole("button", { name: UKRAINE_DESK }));
    await waitFor(() => expect(window.location.search).toBe("?desk=ukraine_russia"));

    first.unmount();
    await mountDashboard();

    const chip = screen.getByRole("button", { name: UKRAINE_DESK });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: KHARKIV })).toBeTruthy();
    expect(queryCard(TAIWAN)).toBeNull();
  });
});

describe("must see", () => {
  it("filters the rail down to sealed rows", async () => {
    stubFetch();
    const { user } = await mountDashboard({ extraRows: [QUIET_ROW] });
    expect(card(NAKOURA)).toBeTruthy();

    await user.click(mustSeeToggle());

    await waitFor(() => expect(queryCard(NAKOURA)).toBeNull());
    expect(screen.getByRole("button", { name: KHARKIV })).toBeTruthy();
    expect(screen.getByText(/must see only/)).toBeTruthy();
  });

  it("brings the unsealed rows back when the toggle is released", async () => {
    stubFetch();
    const { user } = await mountDashboard({ extraRows: [QUIET_ROW] });
    const toggle = mustSeeToggle();

    await user.click(toggle);
    await waitFor(() => expect(queryCard(NAKOURA)).toBeNull());
    await user.click(toggle);

    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(await screen.findByRole("button", { name: NAKOURA })).toBeTruthy();
  });

  it("writes ?must=1 while the filter is on and removes it when released", async () => {
    stubFetch();
    const { user } = await mountDashboard({ extraRows: [QUIET_ROW] });
    const toggle = mustSeeToggle();

    await user.click(toggle);
    await waitFor(() => expect(window.location.search).toBe("?must=1"));
    await user.click(toggle);
    await waitFor(() => expect(window.location.search).toBe(""));
  });
});

describe("record shell", () => {
  it("opens the record shell when a card is clicked", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    await user.click(card(KHARKIV));

    const dialog = await screen.findByRole("dialog", { name: "Nested record" });
    expect(within(dialog).getByRole("heading", { name: KHARKIV })).toBeTruthy();
    expect(window.location.hash).toContain("nest=");
  });

  it("opens the record shell from the keyboard with Enter on a focused card", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const opener = card(TAIWAN);
    opener.focus();

    await user.keyboard("{Enter}");

    const dialog = await screen.findByRole("dialog", { name: "Nested record" });
    expect(within(dialog).getByRole("heading", { name: TAIWAN })).toBeTruthy();
  });

  it("closes the shell on Escape and returns focus to the card that opened it", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const opener = card(KHARKIV);
    await user.click(opener);
    await screen.findByRole("dialog", { name: "Nested record" });

    // The stack is region -> country -> record; Escape pops one level at a time.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("heading", { name: KHARKIV })).toBeNull());
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Nested record" })).toBeNull());
    expect(document.activeElement).toBe(opener);
  });
});

describe("offline retry", () => {
  it("re-fetches exactly once when Retry now is pressed", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(() => Promise.resolve(new Response(null, { status: 503 })));
    await mountDashboard();
    const retry = await goOffline();
    expect(screen.getByRole("alert").textContent).toContain("Offline");
    const before = fetchMock.mock.calls.length;

    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 304 })));
    fireEvent.click(retry);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchMock.mock.calls.length).toBe(before + 1);
  });

  it("announces the retry's answer politely", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(() => Promise.resolve(new Response(null, { status: 503 })));
    const handle = await mountDashboard();
    const retry = await goOffline();
    const answer = {
      ...handle.snapshot,
      revision: "retry-1",
      feeds: [{ id: "usgs45", label: "USGS M4.5+", ok: false, error: "timeout", fetchedAt: HARNESS_NOW, count: 0 }],
    };
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } })),
    );

    fireEvent.click(retry);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // T02/G14: the health line is an always-mounted aria-live region, not a
    // role="status" that is inserted with its text (inserted regions are not
    // reliably announced). It is still the polite announcement for the answer.
    const status = document.querySelector(".status-health");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("1 source failed: USGS M4.5+ (timeout).");
  });
});

describe("empty and capped rails", () => {
  it("names the failed source and says the desk will try again", async () => {
    stubFetch();
    await mountDashboard({
      events: [],
      depth: [],
      deskOf: [],
      parsed: 0,
      feeds: [{ id: "usgs45", label: "USGS M4.5+", ok: false, error: "timeout", fetchedAt: null, count: 0 }],
    });

    const status = within(rail()).getByRole("status");
    expect(status.textContent).toContain("No headlines arrived. USGS M4.5+ (timeout).");
    expect(status.textContent).toContain("The desk will try those sources again.");
  });

  it("names the filter as the reason when rows exist but none match", async () => {
    stubFetch();
    const { user } = await mountDashboard();

    await user.type(searchBox(), "zzzz");

    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Zero rows match this desk, title, or must-see filter.");
    expect(status.textContent).toContain("The window itself is not empty.");
  });

  it("shows the 100-item cap copy when the ledger says rows were held", async () => {
    stubFetch();
    const { user } = await mountDashboard({ railCap: { cap: 100, kept: 100, held: 5 } });

    await user.click(screen.getByText("Desk accounting"));

    expect(screen.getByText(/100 on the rail; 5 held by the 100-item cap/)).toBeTruthy();
  });
});

describe("physical rows", () => {
  it("adds the physical section and its count when quakes are toggled on", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    expect(screen.queryByRole("heading", { name: "Physical" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Quakes and storms" }));

    expect(screen.getByRole("heading", { name: "Physical" })).toBeTruthy();
    expect(screen.getByRole("button", { name: QUAKE })).toBeTruthy();
    expect(screen.getByText(/5 political · 1 physical/)).toBeTruthy();
  });
});

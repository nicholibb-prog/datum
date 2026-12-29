/**
 * T01 round 2 — two claims that only a real DOM can attack:
 *   - R02/R03: "focus returns to the opener" (here via keyboard open + the
 *     Close shell button, a path the owning lane did not drive);
 *   - R08/G10: "cold start complete" — the first paint of a fetching snapshot
 *     must say it is fetching, not claim every source already failed.
 */
/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountDashboard, setLocation, stubFetch } from "@/test/dom-harness";
import type { Snapshot } from "@/lib/types";

const KHARKIV = /Russian bombing kills 12 people in Kharkiv/;

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Nested record" });
}

function queryDialog(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: "Nested record" });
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

describe("claim: focus returns to the opener (R02-2 / R03-2)", () => {
  it("T01r2-focus: keyboard-open a card, close with the Close shell button, focus is the card", async () => {
    stubFetch();
    const { user } = await mountDashboard();
    const opener = screen.getByRole("button", { name: KHARKIV });
    opener.focus();
    expect(document.activeElement).toBe(opener);

    await user.keyboard("{Enter}");
    const shell = await screen.findByRole("dialog", { name: "Nested record" });
    await waitFor(() => expect(shell.contains(document.activeElement)).toBe(true));

    // The card opens the whole stack (record -> country -> region); Close shell
    // steps out one level per press (SPEC.md:12), so it takes three.
    for (let level = 0; level < 3; level += 1) {
      await user.click(within(dialog()).getByRole("button", { name: "Close shell" }));
    }
    await waitFor(() => expect(queryDialog()).toBeNull());
    expect(document.activeElement).toBe(opener);
  });
});

function pendingSnapshot(overrides: Partial<Snapshot> = {}): Partial<Snapshot> {
  return {
    events: [],
    depth: [],
    deskOf: [],
    fetchedAt: null,
    stale: true,
    partial: false,
    parsed: 0,
    phase: "fetching",
    pending: ["BBC News", "Reuters"],
    feeds: [
      { id: "bbc", label: "BBC News", ok: false, error: null, fetchedAt: null, count: 0 },
      { id: "reuters", label: "Reuters", ok: false, error: null, fetchedAt: null, count: 0 },
    ],
    ...overrides,
  };
}

describe("claim: cold start paints a complete state (R08 / G10)", () => {
  it("T01r2-coldpaint: a fetching first paint says Fetching, never 'no source answered'", async () => {
    stubFetch();
    await mountDashboard({ ...pendingSnapshot() });

    expect(screen.getAllByText(/Fetching BBC News, Reuters\./).length).toBeGreaterThan(0);
    expect(screen.queryByText(/No listed source answered/)).toBeNull();
    // One live region for the empty rail, not the rail reason plus DeskState.
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("T01r2-coldpaint: a settled all-down first paint names the failure and the retry", async () => {
    stubFetch();
    await mountDashboard({
      ...pendingSnapshot({
        phase: "settled",
        pending: [],
        feeds: [
          { id: "bbc", label: "BBC News", ok: false, error: "timeout", fetchedAt: null, count: 0 },
          { id: "reuters", label: "Reuters", ok: false, error: "429", fetchedAt: null, count: 0 },
        ],
      }),
    });

    expect(screen.getByText(/No headlines arrived\. BBC News \(timeout\)/)).toBeTruthy();
    expect(screen.getByText(/The desk will try those sources again/)).toBeTruthy();
    expect(screen.queryByText(/Every listed source answered/)).toBeNull();
  });
});

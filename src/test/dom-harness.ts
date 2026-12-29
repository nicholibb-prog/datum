/**
 * Test-only DOM harness (R02, G7).
 *
 * `renderToStaticMarkup` proves a control exists, not that it works. This module
 * mounts the real `<Dashboard />` in jsdom through `@testing-library/react`, with
 * the seed fixture assembled by the same `assemble()` the desk uses, so an
 * interaction test can click, type and press keys against the shipping tree.
 *
 * Nothing here is imported by the app: the file has no `"use client"`, no side
 * effects at import time, and every global it patches is a jsdom gap, not a
 * product behaviour. Each test file opts in with its own per-file
 * `@vitest-environment jsdom` docblock; `vitest.config.mts` is owned by another
 * lane and is not touched here.
 */
import { act, render, type RenderResult } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { createElement } from "react";
import { vi } from "vitest";

import { Dashboard } from "@/components/dashboard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { assemble } from "@/lib/assemble";
import type { DropLedger } from "@/lib/drop-log";
import type { RailCapInfo } from "@/lib/rail-status";
import { seedRawItems } from "@/lib/seed-fixture";
import type { RawItem, Snapshot } from "@/lib/types";

/** One fixed clock for the fixture, so stamps and freshness never drift. */
export const HARNESS_NOW = Date.parse("2026-11-26T20:00:00.000Z");

export type FetchHandler = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type FetchMock = ReturnType<typeof vi.fn<FetchHandler>>;

/**
 * jsdom gaps the desk walks into, patched once. Each one is a browser feature
 * jsdom does not implement, never a stand-in for the behaviour under test.
 */
export function installDomShims(): void {
  // The desk keeps the active desk chip in view; jsdom has no layout engine.
  if (typeof Element !== "undefined" && typeof Element.prototype.scrollIntoView !== "function") {
    Element.prototype.scrollIntoView = () => undefined;
  }
  // The globe panel measures its slot with a ResizeObserver. jsdom has none and
  // every interaction test here targets the rail, not the sphere.
  if (typeof globalThis.ResizeObserver !== "function") {
    class NoopResizeObserver implements ResizeObserver {
      observe(): void {
        /* jsdom never lays anything out */
      }
      unobserve(): void {
        /* nothing to stop observing */
      }
      disconnect(): void {
        /* nothing to disconnect */
      }
    }
    globalThis.ResizeObserver = NoopResizeObserver;
  }
  // base-ui's scroll area asks an element for its running animations after a
  // timeout. jsdom has no Web Animations API, and the unhandled TypeError lands
  // after the test has finished. "No animations" is the truthful answer.
  if (typeof Element !== "undefined" && typeof Element.prototype.getAnimations !== "function") {
    Element.prototype.getAnimations = () => [];
  }
  // jsdom ships no canvas backend: getContext() throws "Not implemented" for
  // every probe. The WebGL probe reads that as "no context", which is exactly
  // what a browser without a GPU answers, so the desk paints its fallback. This
  // keeps the desk on the same path; it is not a stub of the behaviour tested.
  if (typeof HTMLCanvasElement !== "undefined") {
    HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
  }
  // jsdom has no requestIdleCallback, so globe-view falls back to a 600 ms
  // timer and would pull the 1.9 MB three.js chunk into the test process. The
  // shim exists but never fires, which is what a busy main thread does in a
  // real browser: the desk stays interactive and the WebGL chunk stays out of
  // these tests. The globe is covered by the browser e2e lane, not here.
  const idle = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  idle.requestIdleCallback ??= () => 0;
  idle.cancelIdleCallback ??= () => undefined;
}

/**
 * Replaces `fetch` for the mount. The default answers 304, which is what a
 * healthy poll that changed nothing looks like: the desk keeps the snapshot it
 * was given and stays online, so a test only sees the state it mounted.
 */
export function stubFetch(handler?: FetchHandler): FetchMock {
  const fallback: FetchHandler = () => Promise.resolve(new Response(null, { status: 304 }));
  const mock = vi.fn<FetchHandler>(handler ?? fallback);
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** Puts the address bar where a reload or a shared link would leave it. */
export function setLocation(url: string): void {
  window.history.replaceState({}, "", url);
}

/**
 * `assemble()` puts the rail split on the ledger it builds, and the desk reads
 * it (`ledgerLine`), but `Snapshot["ledger"]` is typed as bare `DropLedger`.
 * The harness keeps the runtime shape instead of widening the product type.
 */
export type HarnessLedger = DropLedger & { rail?: RailCapInfo };
export type HarnessSnapshot = Snapshot & { ledger: HarnessLedger };

export interface MountOverrides extends Partial<Snapshot> {
  /**
   * Rows assembled alongside the seed fixture, for a test that needs a row the
   * seed does not carry (e.g. a geopolitical item that is not must-see).
   */
  extraRows?: RawItem[];
  /** The 100-item split the build puts on the ledger when the cap bites. */
  railCap?: RailCapInfo;
}

export interface DashboardHandle extends RenderResult {
  user: UserEvent;
  /** The snapshot the desk was mounted with, overrides applied. */
  snapshot: HarnessSnapshot;
}

function snapshotOf(events: Snapshot["events"], railCap?: RailCapInfo): HarnessSnapshot {
  return {
    events,
    depth: events,
    fetchedAt: HARNESS_NOW,
    stale: false,
    partial: false,
    revision: "seed-1",
    feeds: [
      {
        id: "seed",
        label: "Seeded fixture",
        ok: true,
        error: null,
        fetchedAt: HARNESS_NOW,
        count: events.length,
      },
    ],
    generatedAt: HARNESS_NOW,
    phase: "settled",
    parsed: events.length,
    pending: [],
    synthetic: true,
    deskOf: events,
    ledger: {
      ingested: events.length,
      shown: events.length,
      duplicates: 0,
      rejected: 0,
      reconciled: true,
      byReason: {},
      byReasonRowsUnlisted: 0,
      records: [],
      rail: railCap,
    },
    okkin: null,
    summaries: {},
  };
}

/** The seed fixture, assembled exactly as the desk assembles a live feed. */
export async function seedSnapshot(extraRows: RawItem[] = [], railCap?: RailCapInfo): Promise<HarnessSnapshot> {
  const raw = [...seedRawItems(HARNESS_NOW), ...extraRows];
  return snapshotOf(await assemble(raw, [], HARNESS_NOW), railCap);
}

/**
 * Mounts `<Dashboard />` (inside the tooltip provider the page uses) and waits
 * one macrotask, because the desk restores its view from the URL on a deferred
 * tick. Returns the testing-library result plus a `userEvent` session.
 */
export async function mountDashboard(overrides: MountOverrides = {}): Promise<DashboardHandle> {
  installDomShims();
  const { extraRows, railCap, ...snapshotOverrides } = overrides;
  const snapshot: HarnessSnapshot = { ...(await seedSnapshot(extraRows, railCap)), ...snapshotOverrides };
  const result = render(createElement(TooltipProvider, null, createElement(Dashboard, { initial: snapshot })));
  // The URL restore is deferred one tick (dashboard.tsx); without this the
  // first keystroke can land before `restored` flips and the test races it.
  // Inside `act` so the state update the tick causes is flushed before return.
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
  });
  // user-event has to advance the fake clock itself when a test fakes timers,
  // or every click waits on a timer that only the test can move.
  const user = userEvent.setup(vi.isFakeTimers() ? { advanceTimers: (ms) => vi.advanceTimersByTime(ms) } : {});
  return { ...result, user, snapshot };
}

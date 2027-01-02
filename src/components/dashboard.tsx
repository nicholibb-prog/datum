"use client";

import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import dynamic from "next/dynamic";

import { EventCard } from "@/components/event-card";
import type { GlobePoint } from "@/components/globe-view";
import { Nest, type Shell } from "@/components/nest";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { railPollPlan } from "@/lib/boot";
import { railBrief } from "@/lib/brief";
import { countryName } from "@/lib/countries";
import { DESKS } from "@/lib/desks";
import { sourceLine, sourceLists } from "@/lib/feed-health";
import { formatStamp, viewerZone } from "@/lib/format";
import { pinStackFor } from "@/lib/globe-points";
import { lastDayRows, looksLikeSnapshot, railProgress, railProgressLine } from "@/lib/live-contract";
import { fetchedLine, freshnessLine } from "@/lib/lag-math";
import { clockLine, countsLine, healthStatus } from "@/lib/mast-status";
import {
  deskStateLine,
  nextPollHealth,
  offlineAnnouncement,
  offlineCountdown,
  ONLINE,
  type PollHealth,
} from "@/lib/offline";
import { emptyPanelReason, globeNote, ledgerLine } from "@/lib/rail-status";
import { railPool, toRailEntry, type RailEntry } from "@/lib/rail-entry";
import { regionOf } from "@/lib/regions";
import {
  DEFAULT_VIEW,
  nextDesk,
  parseStackHash,
  parseViewSearch,
  QUERY_MAX,
  stackHash,
  viewAfterEscape,
  viewSearch,
  viewUrl,
  type ViewState,
} from "@/lib/view-state";
import type { GeoEvent, Snapshot } from "@/lib/types";

/** Upper bound on one poll; a socket that never settles must count as a miss. */
const POLL_TIMEOUT_MS = 15_000;
/**
 * Item 89: "fresh" used to mean "first seen since this tab opened", so it never
 * expired and a reload marked nothing. Ten minutes is the desk's own recency
 * promise, measured against the browser clock.
 */
const FRESH_MS = 10 * 60_000;
const DESK_IDS = DESKS.map((entry) => entry.id);

/**
 * The clock ticks once a second. It is its own component so the tick re-renders
 * one paragraph, not the whole desk (2k rows) every second (item 86). Both
 * readings are shown, each labelled (SPEC: UTC and the viewer's zone).
 */
function Clock() {
  const [text, setText] = useState("");
  useEffect(() => {
    // Item 85: clockLine keeps one formatter per zone, built once, not one per second.
    const zone = viewerZone();
    const tick = () => setText(clockLine(new Date(), zone));
    const kick = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, []);
  return <p className="status-clock">{text || "Clock"}</p>;
}

/** Item 97: the offline state shows the attempt and the wait, and takes a retry. */
function OfflineNotice({ health, retryAt, onRetry }: { health: PollHealth; retryAt: () => number; onRetry: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // Once the scheduled time has passed the request is already due (or in
  // flight, up to the 15 s poll timeout); "retrying in 0s" is not plain words.
  const wait = Math.max(0, retryAt() - now);
  return (
    <p className="status-offline">
      {/* Only the stable sentence is the alert; the one-second countdown stays
          outside the live region so it is not re-announced on every tick.
          (W01's aria-hidden/sr-only split and this split fix the same bug; one
          live region only, so the merged version keeps this one.) */}
      <span role="alert">{offlineAnnouncement(health)}</span>
      <span>{offlineCountdown(health, wait, wait > 0)}</span>
      <button type="button" className="retry" onClick={onRetry}>
        Retry now
      </button>
    </p>
  );
}

/**
 * Stale/partial state for the rail. The desk must say when it cannot see the
 * world, even while last-kept rows are still on screen (SPEC: empty, stale and
 * partial-feed states say what happened and that the desk will try again).
 */
function DeskState({ snap }: { snap: Snapshot }) {
  const line = deskStateLine({
    stale: snap.stale,
    partial: snap.partial,
    failed: snap.feeds.filter((feed) => !feed.ok).length,
    listed: snap.feeds.length,
  });
  return line ? (
    <p className="empty" role="status">
      {line}
    </p>
  ) : null;
}

/**
 * G15: the globe is the single largest client chunk (three.js + globe.gl +
 * Natural Earth, ~546 KB gzipped of the page's 800 KB). It is a dynamic import
 * with no SSR, so it is a separate request that the rail's first paint does not
 * wait for; `GlobeSlot` below only asks for it once the browser is idle. The
 * desk is fully usable before it arrives: the rail, the desks, the filter and
 * the nest are all server-rendered or already in the main bundle.
 */
const GlobeViewLazy = dynamic(() => import("@/components/globe-view").then((mod) => mod.GlobeView), {
  ssr: false,
  loading: () => <div className="globe-slot" aria-hidden="true" />,
});

/**
 * `useLayoutEffect` warns when a client component is rendered on the server.
 * The rail's visibility write must happen before paint on the client, and has
 * nothing to do on the server, so this is the standard isomorphic alias.
 */
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export function Dashboard({ initial }: { initial: Snapshot }) {
  const [snap, setSnap] = useState(initial);
  const [view, setView] = useState<ViewState>(DEFAULT_VIEW);
  const [stack, setStack] = useState<Shell[]>([]);
  const [zone, setZone] = useState("UTC");
  const [now, setNow] = useState(0);
  const [health, setHealth] = useState<PollHealth>(ONLINE);
  const healthRef = useRef(health);
  const wasOffline = useRef(false);
  const retryAtRef = useRef(0);
  // Item 69: remember the last content tag so an unchanged poll costs a 304,
  // not a 400 KB body every ten seconds.
  const etag = useRef<string | null>(null);
  const retryRef = useRef<() => void>(() => undefined);
  const knownRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    // Deferred one tick: setting state synchronously in an effect is the lint
    // error globe-view already documents; zone only needs to settle post-mount.
    const kick = window.setTimeout(() => setZone(viewerZone()), 0);
    return () => window.clearTimeout(kick);
  }, []);

  // R05: Retry lives inside the offline banner, so a successful retry unmounts
  // the focused button and the browser drops focus to <body>. If nothing else
  // has claimed focus by the time the banner is gone, hand it to the stable
  // filter field instead of stranding a keyboard reader at the top.
  useEffect(() => {
    if (wasOffline.current && !health.offline && document.activeElement === document.body) {
      document.querySelector<HTMLElement>('input[type="search"]')?.focus();
    }
    wasOffline.current = health.offline;
  }, [health.offline]);

  // Item 89: a minute tick, not the 1 s clock, so a fresh row stops being fresh
  // without freezing the class between 15 s polls.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const kick = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, []);

  const mark = useCallback((result: "ok" | "miss") => {
    const next = nextPollHealth(healthRef.current, result);
    if (next === healthRef.current) return;
    healthRef.current = next;
    setHealth(next);
  }, []);

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const pull = async (): Promise<"fetching" | "settled" | undefined> => {
      const controller = new AbortController();
      const cutoff = window.setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
      try {
        const response = await fetch("/api/events", {
          cache: "no-store",
          signal: controller.signal,
          headers: etag.current ? { "if-none-match": etag.current } : undefined,
        });
        const tag = response.headers.get("etag");
        if (tag) etag.current = tag;
        if (response.status === 304) {
          // Nothing changed: the same snapshot is still on screen.
          mark("ok");
          return "settled";
        }
        if (!response.ok) {
          mark("miss");
          return "fetching";
        }
        const next: unknown = await response.json();
        if (!looksLikeSnapshot(next)) {
          mark("miss");
          return "fetching";
        }
        mark("ok");
        if (stop) return next.phase;
        setSnap((prev) =>
          prev.revision === next.revision
            ? {
                ...prev,
                fetchedAt: next.fetchedAt,
                stale: next.stale,
                partial: next.partial,
                feeds: next.feeds,
                generatedAt: next.generatedAt,
                phase: next.phase,
                parsed: next.parsed,
                pending: next.pending,
                synthetic: next.synthetic,
                depth: next.depth,
              }
            : next,
        );
        return next.phase;
      } catch {
        mark("miss");
        return "fetching";
      } finally {
        window.clearTimeout(cutoff);
      }
    };
    const schedule = (phase: "fetching" | "settled") => {
      const { delayMs } = railPollPlan(phase);
      retryAtRef.current = Date.now() + delayMs;
      timer = window.setTimeout(loop, delayMs);
    };
    const loop = () => {
      void pull().then((phase) => {
        if (stop) return;
        schedule(phase ?? "fetching");
      });
    };
    // Item 97: the manual retry clears the pending wait and polls at once, so it
    // does not need a second code path through the loop.
    retryRef.current = () => {
      window.clearTimeout(timer);
      loop();
    };
    loop();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [mark]);

  // G15: hold the globe chunk until the browser is idle. The fallback is a
  // timer, because Safari has no requestIdleCallback and a reader on a slow
  // link should still get the sphere without a second interaction.
  const [showGlobe, setShowGlobe] = useState(false);
  useEffect(() => {
    const idle = window as IdleWindow;
    const handle = idle.requestIdleCallback?.(() => setShowGlobe(true), { timeout: 1200 });
    const timer = window.setTimeout(() => setShowGlobe(true), 700);
    return () => {
      if (handle !== undefined) idle.cancelIdleCallback?.(handle);
      window.clearTimeout(timer);
    };
  }, []);

  // The query is applied on the urgent render: the rail keeps its rows mounted
  // and only flips `hidden`, so that render is already cheap and a deferred
  // second pass would double the work on every keystroke. Only the globe's view
  // of the same query is deferred (below).
  const query = view.query;
  // G15: the rail is filtered in two steps on purpose. `scoped` is the desk /
  // layer / must-see list, which changes rarely; `filtered` adds the title
  // query, which changes on every keystroke. The rail renders every row in
  // `scoped` and hides the ones the query excludes with the `hidden`
  // attribute, so a keystroke flips attributes on rows that are already
  // mounted instead of creating ~90 card subtrees. Measured at 4x CPU
  // throttle on the production build: mounting 90 cards took 55-70 ms per
  // keystroke, while the same toggle as a visibility change stays inside a
  // frame (see e2e/artifacts/budget.json). EventCard is memoised on the values
  // it prints, so a hidden row is not re-rendered either.
  //
  // No per-outlet cap in the view (geo-t2397u): a busy outlet must not hide a
  // quieter one, and the rail has no per-day ceiling.
  const lastDay = useMemo(() => lastDayRows(snap.events, snap.depth, snap.generatedAt), [snap.events, snap.depth, snap.generatedAt]);
  // The open list stops at 100 rows; a desk or a title filter looks through the whole day.
  const listed = view.desk !== "all" || query.trim() !== "" ? lastDay : snap.events;
  const scoped = useMemo(
    () =>
      listed.filter((event) => {
        if (event.layer === "physical" && !view.physical) return false;
        if (view.mustOnly && !event.mustSee) return false;
        if (view.desk !== "all" && !event.themes.includes(view.desk)) return false;
        return true;
      }),
    [listed, view.mustOnly, view.desk, view.physical],
  );

  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () => (needle ? scoped.filter((event) => event.title.toLowerCase().includes(needle)) : scoped),
    [scoped, needle],
  );

  const politicalAll = useMemo(() => scoped.filter((event) => event.layer === "political"), [scoped]);
  const political = useMemo(() => filtered.filter((event) => event.layer === "political"), [filtered]);
  const shownIds = useMemo(() => new Set(political.map((event) => event.id)), [political]);
  const physicalRows = useMemo(() => filtered.filter((event) => event.layer === "physical"), [filtered]);
  const progress = useMemo(() => railProgress(snap.events, snap.generatedAt), [snap.events, snap.generatedAt]);
  const heldToday = useMemo(() => railProgress(lastDay, snap.generatedAt).perDay, [lastDay, snap.generatedAt]);

  // The globe is the expensive consumer of the filter: every keystroke would
  // otherwise re-mark up to 100 points and re-render the sphere's point layer
  // (or, without WebGL, the 24-country fallback list). The rail is what the
  // reader is typing into, so its update stays urgent and the globe's view of
  // the same query is deferred by one low-priority render. The two agree as
  // soon as the browser is idle; the rail never waits for the globe.
  const globeQuery = useDeferredValue(view.query);
  const globeFiltered = useMemo(() => {
    const globeNeedle = globeQuery.trim().toLowerCase();
    if (globeNeedle === needle) return filtered;
    return globeNeedle ? scoped.filter((event) => event.title.toLowerCase().includes(globeNeedle)) : scoped;
  }, [globeQuery, needle, filtered, scoped]);

  const marked = useMemo(() => {
    const map: Record<string, "event" | "must"> = {};
    for (const event of globeFiltered) {
      const codes = new Set<string>(event.mentionedIso3);
      if (event.countryIso3) codes.add(event.countryIso3);
      for (const code of codes) {
        if (event.mustSee) map[code] = "must";
        else if (map[code] !== "must") map[code] = "event";
      }
    }
    return map;
  }, [globeFiltered]);

  const points: GlobePoint[] = useMemo(
    () =>
      globeFiltered
        .filter((event) => event.lat != null && event.lon != null)
        .map((event) => ({
          id: event.id,
          lat: event.lat as number,
          lng: event.lon as number,
          mustSee: event.mustSee,
          label:
            event.locationName ??
            (event.countryIso3 ? countryName(event.countryIso3) : null) ??
            event.outlet,
        })),
    [globeFiltered],
  );

  // The mounted list: the whole desk-scoped political set, filtered by hiding.
  // One conversion per event, not one per keystroke: the query only flips
  // `hidden` below, so the formatted rows are stable while the reader types.
  const mountedEntries = useMemo(
    () => politicalAll.map((event) => toRailEntry(event, zone, formatStamp)),
    [politicalAll, zone],
  );
  const physicalEntries = useMemo(
    () => physicalRows.map((event) => toRailEntry(event, zone, formatStamp)),
    [physicalRows, zone],
  );
  // Item 92: every rail row is also in `depth`, so the old concat shipped each
  // event twice and a country shell listed its recent items under duplicate keys.
  // The nest resolves ids against the desk-scoped set, not the query-filtered
  // one: a shell that is already open must not lose its record because the
  // reader typed in the filter box behind it.
  const pool = useMemo(() => railPool(mountedEntries, snap.depth), [mountedEntries, snap.depth]);

  // G15: the rail's rows are mounted once per desk/filter change, and the title
  // query only flips the `hidden` property on the rows it excludes. React is
  // told nothing about the flip, so a keystroke writes ~90 attributes instead
  // of reconciling ~100 card subtrees; `RailList` is memoised on its stable
  // props and therefore does not re-render at all. `hidden` is not a paint-only
  // trick: the attribute removes the row from the accessibility tree, so the
  // reader sees exactly the rows the count line describes.
  const listRef = useRef<HTMLUListElement>(null);
  useIsomorphicLayoutEffect(() => {
    const items = listRef.current?.children;
    if (!items) return;
    for (let index = 0; index < items.length; index += 1) {
      const entry = mountedEntries[index];
      if (!entry) continue;
      (items[index] as HTMLElement).hidden = !shownIds.has(entry.id);
    }
  }, [mountedEntries, shownIds]);
  const byId = useMemo(() => new Map(snap.events.map((event) => [event.id, event])), [snap.events]);
  useEffect(() => {
    knownRef.current = new Set(pool.map((event) => event.id));
  }, [pool]);

  const openEvent = useCallback(
    (event: GeoEvent) => {
      const base = pinStackFor(event, regionOf, countryName);
      if (!base) return;
      const next: Shell[] = [{ kind: "region", region: base.region, focusIso: base.country?.iso3 ?? null }];
      if (base.country) next.push({ kind: "country", region: base.region, iso3: base.country.iso3, name: base.country.name });
      next.push({ kind: "event", id: event.id });
      setStack(next);
    },
    [],
  );

  const openCountry = useCallback((iso3: string | null, name?: string) => {
    const region = regionOf(iso3) ?? "Unlisted";
    const next: Shell[] = [{ kind: "region", region, focusIso: iso3 }];
    if (iso3) next.push({ kind: "country", region, iso3, name: name ?? countryName(iso3) });
    setStack(next);
  }, []);

  const openPoint = useCallback(
    (id: string) => {
      // Item 91: one map per snapshot instead of a find() over every row.
      const event = byId.get(id);
      if (event) openEvent(event);
    },
    [byId, openEvent],
  );

  const pop = useCallback(() => setStack((current) => current.slice(0, -1)), []);
  const push = useCallback((shell: Shell) => setStack((current) => [...current, shell]), []);
  const openRow = useCallback((entry: RailEntry) => openEvent(entry), [openEvent]);

  // Items 101/102: the desk, the filter and the nest live in the URL. The server
  // render and the first client render both use DEFAULT_VIEW, then mount applies
  // what the address bar says; a hand-edited or stale value falls back safely.
  const restored = useRef(false);
  useEffect(() => {
    const known = new Set<string>([...initial.events, ...initial.depth].map((event) => event.id));
    // Deferred one tick: setting state synchronously in an effect is a cascading
    // render (the lint rule this codebase documents in globe-view).
    const kick = window.setTimeout(() => {
      const nextView = parseViewSearch(window.location.search, DESK_IDS);
      const nextStack = parseStackHash(window.location.hash, known);
      if (viewSearch(nextView, DESK_IDS) !== "") setView(nextView);
      if (nextStack.length > 0) setStack(nextStack);
      restored.current = true;
    }, 0);
    return () => window.clearTimeout(kick);
  }, [initial]);

  useEffect(() => {
    if (!restored.current) return;
    // G15: a keystroke changes `view.query`, and `viewUrl` serialises the whole
    // view before `replaceState` copies it into the session history. Typing a
    // word would pay that ~40 times. The write is trailing-debounced; the
    // address bar is still correct the moment the reader stops, and a
    // navigation away flushes nothing it would not have written anyway.
    const timer = window.setTimeout(() => {
      const url = viewUrl(window.location.pathname, window.location.search, window.location.hash, view, DESK_IDS);
      if (url === null) return;
      window.history.replaceState(window.history.state, "", url);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [view]);

  const lastStackSize = useRef(0);
  const fromHistory = useRef(false);
  useEffect(() => {
    if (!restored.current) return;
    const hash = stackHash(stack);
    const current = window.location.hash === "#" ? "" : window.location.hash;
    if (fromHistory.current) {
      fromHistory.current = false;
      lastStackSize.current = stack.length;
      return;
    }
    if (current !== hash) {
      const url = `${window.location.pathname}${window.location.search}${hash}`;
      // Opening a shell adds a history entry, so Back closes it instead of
      // leaving the desk; closing one just replaces.
      if (stack.length > lastStackSize.current) window.history.pushState(null, "", url);
      else window.history.replaceState(window.history.state, "", url);
    }
    lastStackSize.current = stack.length;
  }, [stack]);

  useEffect(() => {
    const onPop = () => {
      fromHistory.current = true;
      setStack(parseStackHash(window.location.hash, knownRef.current));
      setView(parseViewSearch(window.location.search, DESK_IDS));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Item 99: the desk row is wider than a phone; keep the active desk in view.
  const desksRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = desksRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    active?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [view.desk]);

  const failed = snap.feeds.filter((feed) => feed.error).map((feed) => ({ label: feed.label, error: feed.error }));
  const updated = snap.fetchedAt ? formatStamp(new Date(snap.fetchedAt).toISOString(), zone).utc : "Not yet";
  const windowPolitical = snap.events.filter((event) => event.layer === "political");
  const filteredView = view.desk !== "all" || view.mustOnly || view.query.trim().length > 0;
  const panelReason = emptyPanelReason({
    windowCount: windowPolitical.length,
    visibleCount: political.length,
    // Physical rows are rendered in this same rail; a reason that says the
    // rail is empty while those rows are on screen is a lie.
    visiblePhysical: physicalRows.length,
    filtered: filteredView,
    phase: snap.phase,
    parsed: snap.parsed,
    pending: snap.pending,
    failed,
  });
  const accounted = ledgerLine(snap.ledger);
  const healthReport = healthStatus({ offline: health.offline, phase: snap.phase, pending: snap.pending, failed });
  // The rail's own state line is rendered by DeskState; it owns the announcement
  // when it is present, so the masthead line does not speak over it.
  const railSpeaks = Boolean(
    deskStateLine({
      stale: snap.stale,
      partial: snap.partial,
      failed: snap.feeds.filter((feed) => !feed.ok).length,
      listed: snap.feeds.length,
    }),
  );
  const counts = railBrief(snap.events);
  const unmarked = globeNote({ political: windowPolitical.length, marked: Object.keys(marked).length, phase: snap.phase });
  const { failed: failedFeeds, ok: okFeeds } = sourceLists(snap.feeds);

  return (
    <div className="datum">
      {snap.synthetic ? <p className="banner">Seeded fixture (DATUM_SEED=1). These headlines are synthetic, not live feeds.</p> : null}
      <header className="mast">
        <div className="brand">
          <svg viewBox="0 0 32 32" className="mark" aria-hidden="true">
            <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="16" cy="16" r="8" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="16" cy="16" r="3" fill="currentColor" />
          </svg>
          <div>
            <p className="word">Datum</p>
            <p className="sub">Public items, attributed. You make the reading.</p>
          </div>
        </div>
        {/* Item 99: seven stacked paragraphs became two lines and a disclosure. */}
        <div className="status">
          <Clock />
          <p className="status-counts">{countsLine(counts, updated)}</p>
          {/* G14/T02: a live region that is inserted together with its text is
              not reliably announced — Chromium, NVDA and VoiceOver all skip a
              region that did not exist before the change. So this one is always
              mounted and always live; only its text changes. `live` is kept as
              the atomic flag: a failure line is one sentence and must not be
              read as two. No `role="status"` here: the empty-rail copy owns
              that role, and two of them make `getByRole("status")` ambiguous
              for every assistive query, ours included. */}
          <p
            className="status-health"
            /* T02r2-1: one event, one voice. When the rail is showing its own
               state line (stale/partial/failure), that line is the announcement
               and this one stays silent; otherwise this is the only region that
               can speak for a feed failure while rows are on screen. */
            aria-live={railSpeaks || health.offline ? "off" : "polite"}
            aria-atomic={healthReport.live ? "true" : "false"}
          >
            {healthReport.text}
          </p>
          {/* Headlines still arrive when no model sorts them, so this is one calm
              line. Always mounted, for the same reason as the line above. */}
          <p className="status-triage" aria-live={railSpeaks || health.offline ? "off" : "polite"} aria-atomic="true">
            {snap.triage?.state === "down" || snap.triage?.state === "paused" ? snap.triage.message : ""}
          </p>
          {health.offline ? (
            <OfflineNotice health={health} retryAt={() => retryAtRef.current} onRetry={() => retryRef.current()} />
          ) : null}
          <details className="status-more">
            <summary>Desk accounting</summary>
            <p className="ledger-line" title="Every parsed item is shown, logged as a duplicate, or logged with a reason.">{accounted}</p>
            {snap.freshness ? (
              <p className="freshness-line" title="Source publish time to first appearance on the map. Goal: p95 under 20 min.">
                {freshnessLine(snap.freshness)}
                <span className="fetch-line" title="Published to first fetch: the part of the wait that polling can fix."> · {fetchedLine(snap.freshness)}</span>
              </p>
            ) : null}
            <p className="status-progress">{railProgressLine(progress, heldToday)}</p>
          </details>
        </div>
      </header>

      <div className="toolbar">
        <Input
          value={view.query}
          onChange={(event) => setView((current) => ({ ...current, query: event.target.value }))}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            const next = viewAfterEscape(view);
            if (!next) return;
            // Stop here: the shell's window listener would close a level instead.
            event.preventDefault();
            event.stopPropagation();
            setView(next);
          }}
          placeholder="Filter titles"
          aria-label="Filter titles"
          className="min-h-11 max-w-sm"
          type="search"
          enterKeyHint="search"
          maxLength={QUERY_MAX}
          autoComplete="off"
        />
        <Button type="button" variant={view.mustOnly ? "default" : "outline"} className="min-h-11" aria-pressed={view.mustOnly} onClick={() => setView((current) => ({ ...current, mustOnly: !current.mustOnly }))} title={`${counts.mustSee} sealed items`}>
          Must see{counts.mustSee > 0 ? ` (${counts.mustSee})` : ""}
        </Button>
        {/* R05: aria-controls may only name an element that exists. The physical
            section renders only while this toggle is on, so a permanent
            reference was an invalid ARIA value (axe critical) in every other
            state. aria-pressed already carries the state. */}
        <Button type="button" variant={view.physical ? "default" : "outline"} className="min-h-11" aria-pressed={view.physical} aria-controls={view.physical ? "physical-section" : undefined} onClick={() => setView((current) => ({ ...current, physical: !current.physical }))}>
          Quakes and storms
        </Button>
        <Button type="button" variant={view.desk === "all" ? "default" : "outline"} className="min-h-11" aria-pressed={view.desk === "all"} onClick={() => setView((current) => ({ ...current, desk: "all" }))}>
          All desks
        </Button>
      </div>
      <div className="desks" ref={desksRef} role="group" aria-label="Desks">
        {DESKS.map((entry) => (
          <Button
            key={entry.id}
            type="button"
            variant={view.desk === entry.id ? "default" : "outline"}
            className="min-h-11"
            aria-pressed={view.desk === entry.id}
            onClick={() => setView((current) => ({ ...current, desk: nextDesk(current.desk, entry.id) }))}
            title={entry.definition}
          >
            {entry.name}
          </Button>
        ))}
      </div>
      {view.desk !== "all" ? <p className="desk-note">{DESKS.find((entry) => entry.id === view.desk)?.definition}</p> : null}

      <main className="stage-wrap">
        <section className="stage" aria-label="Geographic globe">
          {showGlobe ? (
            <GlobeViewLazy marked={marked} points={points} onCountry={openCountry} onPoint={openPoint} />
          ) : (
            // Same box as the sphere, so the rail does not jump when it lands.
            <div className="globe-slot" aria-hidden="true" />
          )}
          {stack.length > 0 ? (
            <Nest
              stack={stack}
              events={pool}
              depth={snap.depth}
              now={snap.generatedAt}
              zone={zone}
              onPop={pop}
              onPush={push}
            />
          ) : null}
          <p className="projection">Geographic globe. WGS84 sphere. Country area is the sphere’s area. Natural Earth 110m. Not Web Mercator.</p>
        </section>

        <aside id="rail" tabIndex={-1} className="rail glass" aria-label="Event rail">
          <div className="rail-head">
            <h1>Window</h1>
            <p className="rail-progress" data-met={progress.met ? "1" : undefined}>{railProgressLine(progress, heldToday)}</p>
            <p>
              {political.length} political{view.physical ? ` · ${physicalRows.length} physical` : ""}
              {view.mustOnly ? " · must see only" : ""}
              {view.query.trim() ? ` · filtered “${view.query.trim()}”` : ""}
            </p>
          </div>
          <Separator />
          <ScrollArea className="rail-scroll">
            {panelReason ? <p className="empty" role="status">{panelReason}</p> : null}
            {/* S01 C-11: keep both live regions but never both at once — DeskState
                has its own role="status", so the !panelReason guard keeps one. */}
            {!panelReason ? <DeskState snap={snap} /> : null}
            {unmarked && !panelReason ? <p className="empty">{unmarked}</p> : null}
            <RailList entries={mountedEntries} now={now} onOpen={openRow} listRef={listRef} />
            {view.physical ? <PhysicalSection entries={physicalEntries} now={now} onOpen={openRow} /> : null}
            {/* Item 95: failures are what an operator needs; the sources that
                answered are one collapsed count, not one more line each. */}
            <details className="sources">
              <summary>
                {failedFeeds.length > 0 ? `${failedFeeds.length} failed` : "Listed sources"} · {snap.feeds.length} listed
              </summary>
              {failedFeeds.length > 0 ? (
                <ul className="sources-failed">
                  {failedFeeds.map((feed) => (
                    <li key={feed.id}>{sourceLine(feed)}</li>
                  ))}
                </ul>
              ) : null}
              {okFeeds.length > 0 ? (
                <details className="sources-ok">
                  <summary>{okFeeds.length} sources answered</summary>
                  <ul>
                    {okFeeds.map((feed) => (
                      <li key={feed.id}>
                        {feed.label} · {feed.count} items
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </details>
            <p className="fine">A must-see seal means a material rule matched, the item names a country or a desk, and it sits in the 7-day depth window, and it is official, corroborated by two listed domains, or a dataset alert. It is not a verdict. No outlet is capped in this view; only volume is bounded. The desk binds to this machine unless a dashboard token is configured.</p>
          </ScrollArea>
        </aside>
      </main>
    </div>
  );
}

/**
 * G15: the political rail's rows. Memoised on purpose — `entries`, `now` and
 * `onOpen` are stable while the reader types, so the whole subtree is skipped
 * and the filter is applied as a `hidden` property write by the caller's layout
 * effect (see `listRef` above).
 */
const RailList = memo(function RailList({
  entries,
  now,
  onOpen,
  listRef,
}: {
  entries: RailEntry[];
  now: number;
  onOpen: (entry: RailEntry) => void;
  listRef: React.RefObject<HTMLUListElement | null>;
}) {
  return (
    <ul className="cards" ref={listRef}>
      {entries.map((event) => (
        <li key={event.id}>
          <EventCard event={event} fresh={now > 0 && now - event.firstSeen < FRESH_MS} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
});

/**
 * The physical section: quakes and hazard alerts, kept apart from the political
 * rail. It is its own named region because the rail holds two `ul.cards` and an
 * unnamed list is indistinguishable from the political one to a screen reader.
 * An open section with no rows says so and names the feeds, instead of showing a
 * heading over an empty list (SPEC: empty states say what happened and that the
 * desk will try again). Rows are filtered by layer here as well as by the
 * caller, so a political item can never be painted in this list.
 */
export function PhysicalSection({
  entries,
  now,
  onOpen,
}: {
  entries: RailEntry[];
  now: number;
  onOpen: (entry: RailEntry) => void;
}) {
  const rows = entries.filter((entry) => entry.layer === "physical");
  return (
    <section id="physical-section" aria-labelledby="physical-label">
      <h2 className="physical-label" id="physical-label">Physical</h2>
      <p className="empty">Earthquakes and hazard alerts. These are not political events.</p>
      {rows.length === 0 ? (
        <p className="empty">No physical items in this window. The quake and hazard feeds are listed under sources; the desk will try again.</p>
      ) : (
        <ul className="cards">
          {rows.map((event) => (
            <li key={event.id}>
              <EventCard event={event} fresh={now > 0 && now - event.firstSeen < FRESH_MS} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

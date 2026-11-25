"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { EventCard } from "@/components/event-card";
import { GlobeView, type GlobePoint } from "@/components/globe-view";
import { Nest, type Shell } from "@/components/nest";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { railPollPlan } from "@/lib/boot";
import { railBrief } from "@/lib/brief";
import { countryName } from "@/lib/countries";
import { DESKS } from "@/lib/desks";
import { formatStamp, viewerZone } from "@/lib/format";
import { pinStackFor } from "@/lib/globe-points";
import { looksLikeSnapshot, railProgress, railProgressLine } from "@/lib/live-contract";
import { fetchedLine, freshnessLine } from "@/lib/lag-math";
import { nextPollHealth, offlineLine, ONLINE, type PollHealth } from "@/lib/offline";
import { emptyPanelReason, failureLine, globeNote, ledgerLine } from "@/lib/rail-status";
import { railPool, toRailEntry, type RailEntry } from "@/lib/rail-entry";
import { regionOf } from "@/lib/regions";
import {
  DEFAULT_VIEW,
  parseStackHash,
  parseViewSearch,
  stackHash,
  viewSearch,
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
/** Item 85: one formatter for the whole module, not one per second. */
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

/**
 * The clock ticks once a second. It is its own component so the tick re-renders
 * one paragraph, not the whole desk (2k rows) every second (item 86).
 */
function Clock() {
  const [text, setText] = useState("");
  useEffect(() => {
    const tick = () => setText(clockFormat.format(new Date()));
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
  return (
    <p className="status-offline" role="alert">
      <span>{offlineLine(health, Math.max(0, retryAt() - now))}</span>
      <button type="button" className="retry" onClick={onRetry}>
        Retry now
      </button>
    </p>
  );
}

export function Dashboard({ initial }: { initial: Snapshot }) {
  const [snap, setSnap] = useState(initial);
  const [view, setView] = useState<ViewState>(DEFAULT_VIEW);
  const [stack, setStack] = useState<Shell[]>([]);
  const [zone, setZone] = useState("UTC");
  const [now, setNow] = useState(0);
  const [health, setHealth] = useState<PollHealth>(ONLINE);
  const healthRef = useRef(health);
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

  const deferredQuery = useDeferredValue(view.query);
  const filtered = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    // No per-outlet cap in the view (geo-t2397u): a busy outlet must not hide
    // a quieter one, and the rail has no per-day ceiling.
    return snap.events.filter((event) => {
      if (event.layer === "physical" && !view.physical) return false;
      if (view.mustOnly && !event.mustSee) return false;
      if (view.desk !== "all" && !event.themes.includes(view.desk)) return false;
      if (needle && !event.title.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [snap.events, deferredQuery, view.mustOnly, view.desk, view.physical]);

  const political = useMemo(() => filtered.filter((event) => event.layer === "political"), [filtered]);
  const physicalRows = useMemo(() => filtered.filter((event) => event.layer === "physical"), [filtered]);
  const progress = useMemo(() => railProgress(snap.events, snap.generatedAt), [snap.events, snap.generatedAt]);

  const marked = useMemo(() => {
    const map: Record<string, "event" | "must"> = {};
    for (const event of filtered) {
      const codes = new Set<string>(event.mentionedIso3);
      if (event.countryIso3) codes.add(event.countryIso3);
      for (const code of codes) {
        if (event.mustSee) map[code] = "must";
        else if (map[code] !== "must") map[code] = "event";
      }
    }
    return map;
  }, [filtered]);

  const points: GlobePoint[] = useMemo(
    () =>
      filtered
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
    [filtered],
  );

  const entries = useMemo(() => political.map((event) => toRailEntry(event, zone, formatStamp)), [political, zone]);
  const physicalEntries = useMemo(
    () => physicalRows.map((event) => toRailEntry(event, zone, formatStamp)),
    [physicalRows, zone],
  );
  // Item 92: every rail row is also in `depth`, so the old concat shipped each
  // event twice and a country shell listed its recent items under duplicate keys.
  const pool = useMemo(() => railPool(entries, snap.depth), [entries, snap.depth]);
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

  const wroteView = useRef(false);
  useEffect(() => {
    if (!restored.current) return;
    if (!wroteView.current) {
      wroteView.current = true;
      return;
    }
    const url = `${window.location.pathname}${viewSearch(view, DESK_IDS)}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", url);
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
    filtered: filteredView,
    phase: snap.phase,
    parsed: snap.parsed,
    pending: snap.pending,
    failed,
  });
  const accounted = ledgerLine(snap.ledger);
  const healthLine = failureLine(failed) ?? (snap.phase === "fetching" ? `Fetching ${snap.pending.slice(0, 3).join(", ") || "listed sources"}.` : "Listed sources answered.");
  const counts = railBrief(snap.events);
  const unmarked = globeNote({ political: windowPolitical.length, marked: Object.keys(marked).length, phase: snap.phase });
  const failedFeeds = snap.feeds.filter((feed) => !feed.ok);
  const okFeeds = snap.feeds.filter((feed) => feed.ok);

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
          <p className="status-counts">
            {counts.political} political · {counts.mustSee} must see · {counts.countries} countries named · updated {updated}
          </p>
          <p className="status-health" role="status" aria-live="polite">
            {healthLine}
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
            <p className="status-progress">{railProgressLine(progress)}</p>
          </details>
        </div>
      </header>

      <div className="toolbar">
        <Input
          value={view.query}
          onChange={(event) => setView((current) => ({ ...current, query: event.target.value }))}
          placeholder="Filter titles"
          aria-label="Filter titles"
          className="min-h-11 max-w-sm"
          type="search"
          enterKeyHint="search"
        />
        <Button type="button" variant={view.mustOnly ? "default" : "outline"} className="min-h-11" aria-pressed={view.mustOnly} onClick={() => setView((current) => ({ ...current, mustOnly: !current.mustOnly }))} title={`${counts.mustSee} sealed items`}>
          Must see{counts.mustSee > 0 ? ` (${counts.mustSee})` : ""}
        </Button>
        <Button type="button" variant={view.physical ? "default" : "outline"} className="min-h-11" aria-pressed={view.physical} onClick={() => setView((current) => ({ ...current, physical: !current.physical }))}>
          Quakes and storms
        </Button>
        <Button type="button" variant={view.desk === "all" ? "default" : "outline"} className="min-h-11" aria-pressed={view.desk === "all"} onClick={() => setView((current) => ({ ...current, desk: "all" }))}>
          All desks
        </Button>
      </div>
      <div className="desks" ref={desksRef}>
        {DESKS.map((entry) => (
          <Button
            key={entry.id}
            type="button"
            variant={view.desk === entry.id ? "default" : "outline"}
            className="min-h-11"
            aria-pressed={view.desk === entry.id}
            onClick={() => setView((current) => ({ ...current, desk: entry.id }))}
            title={entry.definition}
          >
            {entry.name}
          </Button>
        ))}
      </div>
      {view.desk !== "all" ? <p className="desk-note">{DESKS.find((entry) => entry.id === view.desk)?.definition}</p> : null}

      <main className="stage-wrap">
        <section className="stage" aria-label="Geographic globe">
          <GlobeView marked={marked} points={points} onCountry={openCountry} onPoint={openPoint} />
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

        <aside className="rail glass" aria-label="Event rail">
          <div className="rail-head">
            <h1>Window</h1>
            <p className="rail-progress" data-met={progress.met ? "1" : undefined}>{railProgressLine(progress)}</p>
            <p>
              {political.length} political{view.physical ? ` · ${physicalRows.length} physical` : ""}
              {view.mustOnly ? " · must see only" : ""}
              {view.query.trim() ? ` · filtered “${view.query.trim()}”` : ""}
            </p>
          </div>
          <Separator />
          <ScrollArea className="rail-scroll">
            {panelReason ? <p className="empty">{panelReason}</p> : null}
            {unmarked && !panelReason ? <p className="empty">{unmarked}</p> : null}
            <ul className="cards">
              {entries.map((event) => (
                <li key={event.id}>
                  <EventCard event={event} fresh={now > 0 && now - event.firstSeen < FRESH_MS} onOpen={openRow} />
                </li>
              ))}
            </ul>
            {view.physical ? (
              <>
                <h2 className="physical-label">Physical</h2>
                <p className="empty">Earthquakes and hazard alerts. These are not political events.</p>
                <ul className="cards">
                  {physicalEntries.map((event) => (
                    <li key={event.id}>
                      <EventCard event={event} fresh={now > 0 && now - event.firstSeen < FRESH_MS} onOpen={openRow} />
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {/* Item 95: failures are what an operator needs; the 86 sources that
                answered are one collapsed count, not 86 more lines. */}
            <details className="sources">
              <summary>
                {failedFeeds.length > 0 ? `${failedFeeds.length} did not answer` : "Listed sources"} · {snap.feeds.length} listed
              </summary>
              {failedFeeds.length > 0 ? (
                <ul className="sources-failed">
                  {failedFeeds.map((feed) => (
                    <li key={feed.id}>
                      {feed.label} · did not answer{feed.error ? ` (${feed.error})` : ""}
                    </li>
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
            <p className="fine">A must-see seal means a material rule matched, the item names a country or a desk, and it sits in the 7-day depth window, and it is official, corroborated by two listed domains, or a dataset alert. It is not a verdict. No outlet is capped in this view; only volume is bounded. The desk binds to this machine unless DASH_TOKEN is set.</p>
          </ScrollArea>
        </aside>
      </main>
    </div>
  );
}

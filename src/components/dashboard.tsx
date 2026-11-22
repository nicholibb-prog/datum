"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
import { emptyPanelReason, failureLine, globeNote, ledgerLine } from "@/lib/rail-status";
import { toRailEntry, type RailEntry } from "@/lib/rail-entry";
import { regionOf } from "@/lib/regions";
import type { GeoEvent, Snapshot } from "@/lib/types";

/**
 * A poll that fails does not immediately declare the desk offline: one bad
 * request under load is not an outage. Three misses in a row is.
 */
const OFFLINE_AFTER_MISSES = 3;
/** Upper bound on one poll; a socket that never settles must count as a miss. */
const POLL_TIMEOUT_MS = 15_000;

/**
 * The clock ticks once a second. It is its own component so the tick re-renders
 * one paragraph, not the whole desk (2k rows) every second (item 86).
 */
function Clock() {
  const [text, setText] = useState("");
  useEffect(() => {
    const tick = () => {
      setText(
        new Intl.DateTimeFormat("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23",
          timeZoneName: "short",
        }).format(new Date()),
      );
    };
    const kick = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, []);
  return <p>{text || "Clock"}</p>;
}

export function Dashboard({ initial }: { initial: Snapshot }) {
  const [snap, setSnap] = useState(initial);
  const [desk, setDesk] = useState("all");
  const [query, setQuery] = useState("");
  const [mustOnly, setMustOnly] = useState(false);
  const [physical, setPhysical] = useState(false);
  const [stack, setStack] = useState<Shell[]>([]);
  const [zone, setZone] = useState("UTC");
  const [mountedAt] = useState(() => Date.now());
  const [offline, setOffline] = useState(false);
  const misses = useRef(0);
  // Item 69: remember the last content tag so an unchanged poll costs a 304,
  // not a 400 KB body every ten seconds.
  const etag = useRef<string | null>(null);

  useEffect(() => {
    // Deferred one tick: setting state synchronously in an effect is the lint
    // error globe-view already documents; zone only needs to settle post-mount.
    const kick = window.setTimeout(() => setZone(viewerZone()), 0);
    return () => window.clearTimeout(kick);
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
          misses.current = 0;
          if (!stop) setOffline(false);
          return "settled";
        }
        if (!response.ok) {
          misses.current += 1;
          if (!stop && misses.current >= OFFLINE_AFTER_MISSES) setOffline(true);
          return "fetching";
        }
        const next: unknown = await response.json();
        if (!looksLikeSnapshot(next)) {
          misses.current += 1;
          if (!stop && misses.current >= OFFLINE_AFTER_MISSES) setOffline(true);
          return "fetching";
        }
        misses.current = 0;
        if (stop) return next.phase;
        setOffline(false);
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
        misses.current += 1;
        if (!stop && misses.current >= OFFLINE_AFTER_MISSES) setOffline(true);
        return "fetching";
      } finally {
        window.clearTimeout(cutoff);
      }
    };
    const loop = () => {
      void pull().then((phase) => {
        if (stop) return;
        timer = window.setTimeout(loop, railPollPlan(phase ?? "fetching").delayMs);
      });
    };
    loop();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    // No per-outlet cap in the view (geo-t2397u): a busy outlet must not hide
    // a quieter one, and the rail has no per-day ceiling.
    return snap.events.filter((event) => {
        if (event.layer === "physical" && !physical) return false;
        if (mustOnly && !event.mustSee) return false;
        if (desk !== "all" && !event.themes.includes(desk)) return false;
        if (needle && !event.title.toLowerCase().includes(needle)) return false;
        return true;
    });
  }, [snap.events, query, mustOnly, desk, physical]);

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
        .map((event) => ({ id: event.id, lat: event.lat as number, lng: event.lon as number, mustSee: event.mustSee })),
    [filtered],
  );

  const entries = useMemo(() => political.map((event) => toRailEntry(event, zone, formatStamp)), [political, zone]);
  const physicalEntries = useMemo(
    () => physicalRows.map((event) => toRailEntry(event, zone, formatStamp)),
    [physicalRows, zone],
  );
  const pool = useMemo(() => [...entries, ...snap.depth], [entries, snap.depth]);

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
      const event = snap.events.find((entry) => entry.id === id);
      if (event) openEvent(event);
    },
    [snap.events, openEvent],
  );

  const pop = useCallback(() => setStack((current) => current.slice(0, -1)), []);
  const push = useCallback((shell: Shell) => setStack((current) => [...current, shell]), []);
  const openRow = useCallback((entry: RailEntry) => openEvent(entry), [openEvent]);

  const failed = snap.feeds.filter((feed) => feed.error).map((feed) => ({ label: feed.label, error: feed.error }));
  const updated = snap.fetchedAt ? formatStamp(new Date(snap.fetchedAt).toISOString(), zone).utc : "Not yet";
  const windowPolitical = snap.events.filter((event) => event.layer === "political");
  const filteredView = desk !== "all" || mustOnly || query.trim().length > 0;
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
  const freshAfter = mountedAt + 1500;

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
        <div className="status">
          <Clock />
          <p>{counts.mustSee} must see · updated {updated}</p>
          <p>{healthLine} {offline ? "The browser could not reach the desk." : ""}</p>
          <p className="ledger-line" title="Every parsed item is shown, logged as a duplicate, or logged with a reason.">{accounted}</p>
          <p className="status-wide">{counts.political} in the window · {counts.mustSee} must see · {counts.countries} countries named</p>
          {snap.freshness ? <p className="freshness-line" title="Source publish time to first appearance on the map. Goal: p95 under 20 min.">{freshnessLine(snap.freshness)}<span className="fetch-line" title="Published to first fetch: the part of the wait that polling can fix."> · {fetchedLine(snap.freshness)}</span></p> : null}
          <p className="status-narrow">{railProgressLine(progress)}</p>
        </div>
      </header>

      <div className="toolbar">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter titles"
          aria-label="Filter titles"
          className="min-h-11 max-w-sm"
          type="search"
          enterKeyHint="search"
        />
        <Button type="button" variant={mustOnly ? "default" : "outline"} className="min-h-11" aria-pressed={mustOnly} onClick={() => setMustOnly((value) => !value)} title={`${counts.mustSee} sealed items`}>
          Must see{counts.mustSee > 0 ? ` (${counts.mustSee})` : ""}
        </Button>
        <Button type="button" variant={physical ? "default" : "outline"} className="min-h-11" aria-pressed={physical} onClick={() => setPhysical((value) => !value)}>
          Quakes and storms
        </Button>
        <Button type="button" variant={desk === "all" ? "default" : "outline"} className="min-h-11" aria-pressed={desk === "all"} onClick={() => setDesk("all")}>
          All desks
        </Button>
      </div>
      <div className="desks">
        {DESKS.map((entry) => (
          <Button
            key={entry.id}
            type="button"
            variant={desk === entry.id ? "default" : "outline"}
            className="min-h-11"
            aria-pressed={desk === entry.id}
            onClick={() => setDesk(entry.id)}
            title={entry.definition}
          >
            {entry.name}
          </Button>
        ))}
      </div>
      {desk !== "all" ? <p className="desk-note">{DESKS.find((entry) => entry.id === desk)?.definition}</p> : null}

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
            <p>{political.length} political{physical ? ` · ${physicalRows.length} physical` : ""} · {counts.mustSee} must see · {counts.countries} countries named</p>
          </div>
          <Separator />
          <ScrollArea className="rail-scroll">
            {panelReason ? <p className="empty">{panelReason}</p> : null}
            {unmarked && !panelReason ? <p className="empty">{unmarked}</p> : null}
            <ul className="cards">
              {entries.map((event) => (
                <li key={event.id}>
                  <EventCard event={event} fresh={event.firstSeen > freshAfter} onOpen={openRow} />
                </li>
              ))}
            </ul>
            {physical ? (
              <>
                <h2 className="physical-label">Physical</h2>
                <p className="empty">Earthquakes and hazard alerts. These are not political events.</p>
                <ul className="cards">
                  {physicalEntries.map((event) => (
                    <li key={event.id}>
                      <EventCard event={event} fresh={event.firstSeen > freshAfter} onOpen={openRow} />
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <details className="sources">
              <summary>Listed sources ({snap.feeds.length})</summary>
              <ul>
                {snap.feeds.map((feed) => (
                  <li key={feed.id}>
                    {feed.label} · {feed.ok ? `${feed.count} items` : `did not answer${feed.error ? ` (${feed.error})` : ""}`}
                  </li>
                ))}
              </ul>
            </details>
            <p className="fine">A must-see seal means a material rule matched, the item names a country or a desk, and it sits in the 7-day depth window, and it is official, corroborated by two listed domains, or a dataset alert. It is not a verdict. Each outlet is capped at 8 items in this view. The desk binds to this machine unless DASH_TOKEN is set.</p>
          </ScrollArea>
        </aside>
      </main>
    </div>
  );
}


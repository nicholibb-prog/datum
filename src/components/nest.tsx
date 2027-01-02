"use client";

import { useEffect, useRef, useState } from "react";

import { depthBrief } from "@/lib/brief";
import { reportedByLabel } from "@/lib/corroboration";
import { countryName } from "@/lib/countries";
import { depthPeers } from "@/lib/depth";
import { deskById } from "@/lib/desks";
import { formatStamp } from "@/lib/format";
import { regionOf } from "@/lib/regions";
import { sealFacts } from "@/lib/must-see";
import { canonicalUrl, listedDomain } from "@/lib/url";
import { verdictSentence } from "@/lib/verdict-label";
import { disputeLine, WIRES, wireBoard } from "@/lib/wire-board";
import { CLASS_DEFINITION, CLASS_LABEL, type GeoEvent } from "@/lib/types";
import { Button } from "@/components/ui/button";

export type Shell =
  | { kind: "region"; region: string; focusIso?: string | null }
  | { kind: "country"; region: string; iso3: string; name: string }
  | { kind: "event"; id: string }
  | { kind: "depth"; id: string }
  | { kind: "sources"; id: string }
  | { kind: "wires"; id: string };

interface NestProps {
  stack: Shell[];
  events: GeoEvent[];
  depth: GeoEvent[];
  now: number;
  zone: string;
  onPop: () => void;
  onPush: (shell: Shell) => void;
}

/** Stops a Tab key can land on. Inert (lower) layers are filtered out below. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Next Tab stop inside the dialog. Out of range means focus was outside it. */
export function trapTabIndex(index: number, length: number, shift: boolean): number {
  if (length <= 0) return -1;
  if (index < 0) return shift ? length - 1 : 0;
  if (shift) return index === 0 ? length - 1 : index - 1;
  return index === length - 1 ? 0 : index + 1;
}

export function Nest({ stack, events, depth, now, zone, onPop, onPush }: NestProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const top = stack.length - 1;

  // W04/W09b: closing the last shell unmounted the nest and dropped focus on
  // <body>, so a keyboard reader lost their place in the rail. Remember whatever
  // opened the nest (the rail row, a pin chip, a country in the fallback list)
  // and hand focus back when the nest goes away. Declared before the focus
  // effect below, which runs on mount and would otherwise record the Close
  // button itself. The stack only reaches zero by unmounting this component, so
  // this cleanup is the "stack popped to zero" hook.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const active = typeof document === "undefined" ? null : document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    return () => {
      const target = opener.current;
      // G15: the rail keeps a filtered-out row mounted and hides it with the
      // `hidden` attribute, so `isConnected` is no longer enough — focusing an
      // invisible row would strand the reader on nothing. A hidden row is gone
      // for this purpose, exactly as an unmounted one was.
      if (target && target.isConnected && !target.closest("[hidden]")) {
        target.focus();
        return;
      }
      // W09b: the opener can be gone by the time the last shell closes (a poll
      // replaced the row, or the filter no longer matches it). Falling through
      // would strand focus on <body>; the desk's search field is the stable
      // keyboard entry point beside the rows, so return there instead. It sits
      // in the toolbar above the rail, not inside `.rail` (R03: the old
      // `.rail input[type="search"]` selector never matched, so focus fell to
      // <body> exactly in the case this branch exists for).
      const fallback = document.querySelector<HTMLElement>('input[type="search"]');
      if (fallback && fallback.isConnected) fallback.focus();
    };
  }, []);

  useEffect(() => {
    backRef.current?.focus();
  }, [stack]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onPop();
        return;
      }
      if (event.key !== "Tab") return;
      // W09: the dialog owns the Tab order. Without this the stop after the
      // last row was the rail behind the shell, so keyboard focus escaped.
      const root = dialogRef.current;
      if (!root) return;
      const stops = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (element) => !element.closest("[inert]") && element.getAttribute("aria-hidden") !== "true",
      );
      if (stops.length === 0) return;
      const next = trapTabIndex(stops.indexOf(document.activeElement as HTMLElement), stops.length, event.shiftKey);
      const target = stops[next];
      if (!target) return;
      event.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPop]);

  return (
    <div ref={dialogRef} className="nest" role="dialog" aria-modal="true" aria-label="Nested record">
      {stack.map((shell, index) => {
        const active = index === top;
        return (
          <section
            key={`${shell.kind}-${index}`}
            className={active ? "doll glass" : "doll flat"}
            style={{ inset: `${12 + index * 14}px` }}
            aria-hidden={active ? undefined : true}
            {...(active ? {} : { inert: true })}
          >
            {active ? (
              <Button ref={backRef} type="button" variant="outline" className="min-h-11" onClick={onPop}>
                Close shell
              </Button>
            ) : null}
            <p className="doll-kicker">
              Shell {index + 1} of {stack.length}
            </p>
            {active ? <ShellBody shell={shell} events={events} depth={depth} now={now} zone={zone} onPush={onPush} /> : null}
          </section>
        );
      })}
    </div>
  );
}

export interface RegionRow {
  iso: string;
  name: string;
  count: number;
  must: number;
  /** The country the globe click named, so the shell can point at it. */
  focus: boolean;
}

/** Countries named by the window's items, per region, biggest count first. */
export function regionRows(
  events: Pick<GeoEvent, "countryIso3" | "mentionedIso3" | "mustSee">[],
  region: string,
  focusIso?: string | null,
): RegionRow[] {
  const counts = new Map<string, { name: string; count: number; must: number }>();
  for (const event of events) {
    const codes = new Set<string>();
    if (event.countryIso3) codes.add(event.countryIso3);
    for (const code of event.mentionedIso3) codes.add(code);
    for (const code of codes) {
      if (regionOf(code) !== region) continue;
      const current = counts.get(code) ?? { name: countryName(code), count: 0, must: 0 };
      current.count += 1;
      if (event.mustSee) current.must += 1;
      counts.set(code, current);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([iso, row]) => ({ iso, ...row, focus: Boolean(focusIso) && iso === focusIso }));
}

/** The depth list is capped; the count copy has to say so. */
export const DEPTH_LIST_MAX = 24;

export function depthList<T>(peers: T[]): { shown: T[]; hidden: number } {
  return { shown: peers.slice(0, DEPTH_LIST_MAX), hidden: Math.max(0, peers.length - DEPTH_LIST_MAX) };
}

/**
 * SPEC security: an external link is http(s) only. A feed address with any
 * other scheme (or none) is not a link at all.
 */
export function sourceHref(url: string): string | null {
  return canonicalUrl(url);
}

/** Where the row sits on the globe, said the same way the pin rules do. */
export function pointCopy(event: Pick<GeoEvent, "lat" | "lon" | "locationName">): string {
  if (event.lat == null || event.lon == null) return "No verified point. The country highlight is a name in the title.";
  return event.locationName ? `Place string: ${event.locationName}` : "Point on the globe. No place string.";
}

/** Listed domains behind a row, by the same rule the seal gate used. */
export function listedDomains(event: Pick<GeoEvent, "sources">): number {
  const domains = new Set<string>();
  for (const source of event.sources) {
    const domain = listedDomain(source.url, source.outlet);
    if (domain) domains.add(domain);
  }
  return domains.size;
}

function ShellBody({
  shell,
  events,
  depth,
  now,
  zone,
  onPush,
}: {
  shell: Shell;
  events: GeoEvent[];
  depth: GeoEvent[];
  now: number;
  zone: string;
  onPush: (shell: Shell) => void;
}) {
  if (shell.kind === "region") {
    const rows = regionRows(events, shell.region, shell.focusIso);
    // The globe always opens a region with the country that was clicked. When
    // that country has no item in the window the list used to say nothing
    // about it, so the click looked broken.
    const focusName = shell.focusIso ? countryName(shell.focusIso) : null;
    const focusListed = rows.some((row) => row.focus);
    return (
      <>
        <h2 className="doll-title">{shell.region}</h2>
        <p className="doll-copy">Countries named in the current window. A count is a name in a headline, not a finding about the country.</p>
        {rows.length === 0 ? <p className="doll-copy">No listed item names a country in this region.</p> : null}
        {shell.focusIso && !focusListed ? <p className="doll-copy">{focusName} is not named in the current window.</p> : null}
        <ul className="doll-list">
          {rows.map((row) => (
            <li key={row.iso}>
              <button
                type="button"
                className="doll-row"
                aria-current={row.focus ? "true" : undefined}
                style={row.focus ? { borderColor: "#c6a15b", background: "rgba(198, 161, 91, 0.16)" } : undefined}
                onClick={() => onPush({ kind: "country", region: shell.region, iso3: row.iso, name: row.name })}
              >
                <span>{row.name}</span>
                <span>{row.count} {row.must > 0 ? `· ${row.must} must see` : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }

  if (shell.kind === "country") {
    const rows = events.filter(
      (event) => event.countryIso3 === shell.iso3 || event.mentionedIso3.includes(shell.iso3),
    );
    return (
      <>
        <h2 className="doll-title">{shell.name}</h2>
        <p className="doll-copy">{rows.length} items in this window name this country or place a dot here. {rows.filter((event) => event.mustSee).length} must see. {new Set(rows.map((event) => event.outlet)).size} outlets. A count is not a finding.</p>
        {rows.length === 0 ? <p className="doll-copy">Nothing in the window.</p> : null}
        <ul className="doll-list">
          {rows.map((event) => (
            <li key={event.id}>
              <button type="button" className="doll-row" onClick={() => onPush({ kind: "event", id: event.id })}>
                <span>{event.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }

  // The record shell must open the same row the rail and the globe pin used.
  // Look locally first (the rail passes its own rows), then fall back to the
  // deeper 7-day pool so an old sealed record still resolves.
  const local = events.find((entry) => entry.id === shell.id);
  const event = local ?? depth.find((entry) => entry.id === shell.id);
  if (!event) return <p className="doll-copy">This item left the window.</p>;
  const time = formatStamp(event.seenAt, zone);

  if (shell.kind === "depth") {
    const related = depthPeers(event, depth, now);
    const { shown, hidden } = depthList(related);
    return (
      <>
        <h2 className="doll-title">7-day depth</h2>
        <DepthCopy subject={event} peers={related} />
        {shown.length === 0 ? <p className="doll-copy">No other item in the last 7 days shares a country or a desk.</p> : null}
        {hidden > 0 ? <p className="doll-copy">Showing the {shown.length} most recent of {related.length}.</p> : null}
        <ul className="doll-list">
          {shown.map((entry) => (
            <li key={entry.id}>
              <button type="button" className="doll-row" onClick={() => onPush({ kind: "event", id: entry.id })}>
                <span>{entry.title}</span>
                <span>{entry.outlet}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }

  if (shell.kind === "sources") {
    return (
      <>
        <h2 className="doll-title">Source records</h2>
        <p className="doll-copy">Titles are stored as published. Article text is not copied.</p>
        <ul className="doll-list">
          {event.sources.map((source) => {
            const stamp = formatStamp(source.seenAt, zone);
            const href = sourceHref(source.url);
            return (
              <li key={`${source.outlet}-${source.url}`} className="source-record">
                <p>{source.outlet}</p>
                <p>{CLASS_LABEL[source.outletClass]} · {stamp.utc}</p>
                <p>{stamp.local}</p>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    Open original
                  </a>
                ) : (
                  <p>No safe link. The stored address is not http(s).</p>
                )}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  const board = event.layer === "political" ? wireBoard(event, [...events, ...depth]) : null;
  if (shell.kind === "wires" && board) {
    const dispute = disputeLine(board);
    return (
      <>
        <h2 className="doll-title">Wires side by side</h2>
        {dispute ? <p className="wire-dispute">{dispute}</p> : null}
        <p className="doll-copy">
          The same {WIRES.length} wires for every story, in alphabetical order. Silent means Datum found no matching headline there.
        </p>
        <ul className="wire-grid">
          {board.slots.map((slot) => (
            <li key={slot.outlet} className="wire-slot" data-silent={slot.lines.length === 0 ? "1" : undefined}>
              <p className="wire-name">{slot.outlet}</p>
              {slot.lines.length === 0 ? <p>Silent</p> : null}
              {slot.lines.map((line) => (
                <div key={line.title}>
                  <p dir="auto">{line.title}</p>
                  <p className="wire-when">
                    {line.denies ? "Denial · " : ""}
                    {formatStamp(line.seenAt, zone).utc}
                  </p>
                </div>
              ))}
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <h2 className="doll-title">{event.title}</h2>
      <p className="doll-copy">{time.utc}</p>
      <p className="doll-copy">{time.local}</p>
      <p className="doll-copy">
        {event.outlet} · {CLASS_LABEL[event.outletClass]} · {CLASS_DEFINITION[event.outletClass]}
      </p>
      <p className="doll-copy">{reportedByLabel(event.sources)}.</p>
      {board?.disputed ? <p className="wire-dispute">{disputeLine(board)}</p> : null}
      <p className="doll-copy">
        {sealFacts({
          reasons: event.mustSeeReasons,
          official: event.sources.some((source) => source.outletClass === "official") || event.outletClass === "official",
          domainCount: listedDomains(event),
          dataset: event.outletClass === "dataset",
          mustSee: event.mustSee,
        })}
      </p>
      {event.mustSee ? <p className="seal">Must see</p> : null}
      <p className="doll-copy">{verdictSentence(event)}</p>
      <p className="doll-copy">{pointCopy(event)}</p>
      {event.themes.length > 0 ? (
        <p className="doll-copy">Desks: {event.themes.map((id) => deskById(id)?.name ?? id).join(", ")}</p>
      ) : (
        <p className="doll-copy">No desk query matched.</p>
      )}
      {event.themes.length > 0 || event.countryIso3 || event.mentionedIso3.length > 0 || event.officialAnchor ? (
        <Button type="button" variant="outline" className="min-h-11" onClick={() => onPush({ kind: "depth", id: event.id })}>
          7-day depth
        </Button>
      ) : null}
      {board ? (
        <Button type="button" variant="outline" className="min-h-11" onClick={() => onPush({ kind: "wires", id: event.id })}>
          Wires side by side ({board.carrying} of {WIRES.length})
        </Button>
      ) : null}
      <SummaryButton title={event.title} />
      <Button type="button" variant="outline" className="min-h-11" onClick={() => onPush({ kind: "sources", id: event.id })}>
        Source records
      </Button>
    </>
  );
}

function DepthCopy({ subject, peers }: { subject: GeoEvent; peers: GeoEvent[] }) {
  const brief = depthBrief([subject, ...peers]);
  const countries = brief.countries.map((code) => countryName(code)).join(", ");
  const desks = brief.desks.map((id) => deskById(id)?.name ?? id).join(", ");
  return (
    <p className="doll-copy">
      {brief.peers} other items from the last 7 days share a country or a desk.
      {countries ? ` Countries named: ${countries}.` : " No country name in this set."}
      {desks ? ` Desks: ${desks}.` : " No desk."}
      {brief.from && brief.to ? ` Span ${brief.from.slice(0, 10)} to ${brief.to.slice(0, 10)}.` : ""}
      {` ${brief.multi} reported by more than one listed outlet.`} Titles are stored as published. This is a count, not a verdict.
    </p>
  );
}

/** Longer than the route's own 45 s answer, so a dead socket still ends. */
const SUMMARY_CLIENT_TIMEOUT_MS = 50_000;

export function SummaryButton({ title }: { title: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const running = useRef(false);
  const shownFor = useRef(title);
  const mounted = useRef(true);

  // A second record opens at the same stack position, so React reuses this
  // component: drop the previous item's summary and cancel its call instead of
  // showing one headline's summary under another headline.
  useEffect(() => {
    if (shownFor.current === title) return;
    shownFor.current = title;
    inFlight.current?.abort();
    inFlight.current = null;
    running.current = false;
    setBusy(false);
    setText(null);
    setError(null);
  }, [title]);

  useEffect(() => {
    // T02r2-2: React StrictMode mounts, unmounts and mounts again in dev. The
    // initial `useRef(true)` only covers the first mount, so the simulated
    // unmount left this false for the life of the component and every triage
    // result was dropped: the button said "Summarizing…" forever. Re-arm on
    // every mount.
    mounted.current = true;
    return () => {
      mounted.current = false;
      inFlight.current?.abort();
    };
  }, []);

  async function run() {
    // A double click can land before the disabled re-render, and the second
    // call would only get a 429 and overwrite the first one's pending state.
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    setText(null);
    const controller = new AbortController();
    inFlight.current = controller;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SUMMARY_CLIENT_TIMEOUT_MS);
    try {
      const response = await fetch("/api/summarize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
        signal: controller.signal,
      });
      const body = (await response.json().catch(() => null)) as { text?: string; error?: string } | null;
      if (!mounted.current) return;
      if (!response.ok) {
        setText(null);
        // Use the server's named failure. The old copy invented "Ollama is not
        // running" for a 403, a 429 without a body, or any 5xx.
        setError(body?.error || `The local summarizer did not answer (HTTP ${response.status}). The feed is unaffected.`);
      } else if (!body?.text?.trim()) {
        setText(null);
        setError("The local summarizer returned nothing. Try again.");
      } else {
        setText(body.text.trim());
      }
    } catch {
      if (!mounted.current) return;
      if (timedOut) {
        setError("The local summarizer is taking too long. Try again; the feed is unaffected.");
      } else if (!controller.signal.aborted) {
        setText(null);
        setError("The desk could not reach the local summarizer. The feed is unaffected.");
      }
      // Aborted because another record opened: the title effect already reset
      // this component, so say nothing about the abandoned call.
    } finally {
      clearTimeout(timer);
      if (inFlight.current === controller) {
        inFlight.current = null;
        running.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        onClick={() => void run()}
        disabled={busy}
        aria-busy={busy}
      >
        {busy ? "Summarizing on this machine…" : "Summarize on this machine"}
      </Button>
      {/* One live region for the wait and the answer: a refused connection comes
          back within milliseconds, and two regions would speak over each other. */}
      <div role="status" aria-live="polite">
        {busy ? <p className="doll-copy">Asking Ollama at 127.0.0.1:11434. This is not part of the feed refresh.</p> : null}
        {error ? <p className="doll-copy">{error}</p> : null}
        {text ? <p className="doll-copy">{text}</p> : null}
      </div>
    </>
  );
}


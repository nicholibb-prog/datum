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
import { ALLOW_DOMAINS, registrableDomain } from "@/lib/url";
import { CLASS_DEFINITION, CLASS_LABEL, type GeoEvent } from "@/lib/types";
import { Button } from "@/components/ui/button";

export type Shell =
  | { kind: "region"; region: string; focusIso?: string | null }
  | { kind: "country"; region: string; iso3: string; name: string }
  | { kind: "event"; id: string }
  | { kind: "depth"; id: string }
  | { kind: "sources"; id: string };

interface NestProps {
  stack: Shell[];
  events: GeoEvent[];
  depth: GeoEvent[];
  now: number;
  zone: string;
  onPop: () => void;
  onPush: (shell: Shell) => void;
}

export function Nest({ stack, events, depth, now, zone, onPop, onPush }: NestProps) {
  const backRef = useRef<HTMLButtonElement>(null);
  const top = stack.length - 1;

  useEffect(() => {
    backRef.current?.focus();
  }, [stack]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onPop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPop]);

  return (
    <div className="nest" role="dialog" aria-label="Nested record">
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

function listedDomains(event: GeoEvent): number {
  const domains = new Set<string>();
  for (const source of event.sources) {
    const domain = registrableDomain(source.url);
    if (domain && ALLOW_DOMAINS.has(domain)) domains.add(domain);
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
    const counts = new Map<string, { name: string; count: number; must: number }>();
    for (const event of events) {
      const codes = new Set<string>();
      if (event.countryIso3) codes.add(event.countryIso3);
      for (const code of event.mentionedIso3) codes.add(code);
      for (const code of codes) {
        if (regionOf(code) !== shell.region) continue;
        const current = counts.get(code) ?? { name: countryName(code), count: 0, must: 0 };
        current.count += 1;
        if (event.mustSee) current.must += 1;
        counts.set(code, current);
      }
    }
    const rows = [...counts.entries()].sort((a, b) => b[1].count - a[1].count);
    return (
      <>
        <h2 className="doll-title">{shell.region}</h2>
        <p className="doll-copy">Countries named in the current window. A count is a name in a headline, not a finding about the country.</p>
        {rows.length === 0 ? <p className="doll-copy">No listed item names a country in this region.</p> : null}
        <ul className="doll-list">
          {rows.map(([iso, row]) => (
            <li key={iso}>
              <button
                type="button"
                className="doll-row"
                onClick={() => onPush({ kind: "country", region: shell.region, iso3: iso, name: row.name })}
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
    const shown = related.slice(0, 24);
    return (
      <>
        <h2 className="doll-title">7-day depth</h2>
        <DepthCopy subject={event} peers={related} />
        {shown.length === 0 ? <p className="doll-copy">No other item in the last 7 days shares a country or a desk.</p> : null}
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
            return (
              <li key={`${source.outlet}-${source.url}`} className="source-record">
                <p>{source.outlet}</p>
                <p>{CLASS_LABEL[source.outletClass]} · {stamp.utc}</p>
                <p>{stamp.local}</p>
                <a href={source.url} target="_blank" rel="noopener noreferrer">
                  Open original
                </a>
              </li>
            );
          })}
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
      {event.locationName ? <p className="doll-copy">Place string: {event.locationName}</p> : <p className="doll-copy">No verified point. The country highlight is a name in the title.</p>}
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

function SummaryButton({ title }: { title: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/summarize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const body = (await response.json().catch(() => null)) as { text?: string; error?: string } | null;
      if (!response.ok || !body?.text) {
        setText(null);
        setError(body?.error || "Ollama is not running at 127.0.0.1:11434.");
      } else {
        setText(body.text);
      }
    } catch {
      setText(null);
      setError("The desk could not reach the local summarizer at 127.0.0.1:11434.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void run()} disabled={busy}>
        Summarize on this machine
      </Button>
      {busy ? <p className="doll-copy">Asking Ollama at 127.0.0.1:11434. This is not part of the feed refresh.</p> : null}
      {error ? <p className="doll-copy">{error}</p> : null}
      {text ? <p className="doll-copy">{text}</p> : null}
    </>
  );
}


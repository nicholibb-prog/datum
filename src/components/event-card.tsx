"use client";

import { memo } from "react";

import { reportedByLabel } from "@/lib/corroboration";
import type { RailEntry } from "@/lib/rail-entry";
import { Badge } from "@/components/ui/badge";
import { CLASS_LABEL, REASON_GLOSS } from "@/lib/types";
import { verdictLabel } from "@/lib/verdict-label";

interface CardProps {
  event: RailEntry;
  fresh: boolean;
  onOpen: (event: RailEntry) => void;
}

/** The gloss the card shows for a seal reason, never the raw rule token. */
function gloss(reason: string): string {
  return REASON_GLOSS[reason] ?? reason;
}

function EventCardInner({ event, fresh, onOpen }: CardProps) {
  // SPEC: the badge text is the rule gloss. The seal pill reads the rule that
  // matched ("Fatalities reported"), not a bare "Must see"; any further rules
  // stay on their own line so none of them is hidden.
  const reasons = event.mustSee ? event.mustSeeReasons.map(gloss) : [];
  const seal = reasons[0] ?? "Must see";
  const flag = event.mustSee ? event.mustSeeReasons[0] ?? "must see" : "";
  // The local stamp sits under the UTC one and only when it differs, so a UTC
  // viewer (and the server render) sees one line, not two identical ones.
  const verdict = verdictLabel(event);
  const local = event.whenLocal && event.whenLocal !== event.when ? event.whenLocal : "";
  return (
    <button
      type="button"
      className={fresh ? "card fresh" : "card"}
      data-layer={event.layer}
      data-must-see={event.mustSee ? "1" : undefined}
      onClick={() => onOpen(event)}
      onKeyDown={(keyEvent) => {
        // Stop the keystroke at the row: the nest's Escape handler pops a shell
        // and must not also fire while the row still has focus.
        if (keyEvent.key === "Enter" || keyEvent.key === " ") keyEvent.stopPropagation();
      }}
    >
      {event.mustSee ? <span className="sr-only">Must see. </span> : null}
      <span className="card-when">
        <span className="card-time">{event.when}</span>
        {local ? <span className="card-local">{local}</span> : null}
      </span>
      {event.mustSee ? (
        <span className="must-flag" data-reason={flag}>
          <Badge variant="destructive">{seal}</Badge>
        </span>
      ) : null}
      <span className="card-title" dir="auto">
        {event.title}
      </span>
      <span className="card-meta">
        {event.outlet} · {CLASS_LABEL[event.outletClass]}
        {` · ${reportedByLabel(event.sources)}`}
      </span>
      {verdict ? <span className="card-verdict">{verdict}</span> : null}
      {reasons.length > 1 ? <span className="card-reasons">{reasons.slice(1).join(" · ")}</span> : null}
    </button>
  );
}

/**
 * Every rebuild produces new `GeoEvent` and `RailEntry` objects, so the default
 * shallow compare never matched (item 100). Compare the values the card shows:
 * a row whose title, stamp, seal and freshness are unchanged does not re-render.
 * The seal gloss, the outlet class label and the corroboration copy are text on
 * the card too, so a changed class or source set must re-render even when the
 * row counts and the title did not change.
 */
export function sameCard(prev: CardProps, next: CardProps): boolean {
  return (
    prev.fresh === next.fresh &&
    prev.onOpen === next.onOpen &&
    prev.event.id === next.event.id &&
    prev.event.title === next.event.title &&
    prev.event.when === next.event.when &&
    prev.event.whenLocal === next.event.whenLocal &&
    prev.event.mustSee === next.event.mustSee &&
    prev.event.mustSeeReasons.join("\u0000") === next.event.mustSeeReasons.join("\u0000") &&
    prev.event.outlet === next.event.outlet &&
    prev.event.outletClass === next.event.outletClass &&
    verdictLabel(prev.event) === verdictLabel(next.event) &&
    reportedByLabel(prev.event.sources) === reportedByLabel(next.event.sources)
  );
}

export const EventCard = memo(EventCardInner, sameCard);

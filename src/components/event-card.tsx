"use client";

import { memo } from "react";

import { reportedByLabel } from "@/lib/corroboration";
import type { RailEntry } from "@/lib/rail-entry";
import { Badge } from "@/components/ui/badge";
import { CLASS_LABEL, REASON_GLOSS } from "@/lib/types";

function EventCardInner({ event, fresh, onOpen }: { event: RailEntry; fresh: boolean; onOpen: (event: RailEntry) => void }) {
  // Badges spell the reason out. The title carries the sealed text so a filter
  // and a screenshot both show why an item is marked, not just that it is.
  const reasons = event.mustSee ? event.mustSeeReasons.map((reason) => REASON_GLOSS[reason] ?? reason) : [];
  const flag = event.mustSee ? event.mustSeeReasons[0] ?? "must see" : "";
  // The local stamp sits under the UTC one and only when it differs, so a UTC
  // viewer (and the server render) sees one line, not two identical ones.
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
      aria-label={event.mustSee ? `Must see: ${event.title}` : event.title}
    >
      <span className="card-when">
        <span className="card-time">{event.when}</span>
        {local ? <span className="card-local">{local}</span> : null}
      </span>
      {event.mustSee ? (
        <span className="must-flag" data-reason={flag} aria-hidden="true">
          <Badge variant="destructive">Must see</Badge>
        </span>
      ) : null}
      <span className="card-title">{event.title}</span>
      <span className="card-meta">
        {event.outlet} · {CLASS_LABEL[event.outletClass]}
        {` · ${reportedByLabel(event.sources)}`}
      </span>
      {reasons.length > 0 ? <span className="card-reasons">{reasons.join(" · ")}</span> : null}
    </button>
  );
}

/**
 * Every rebuild produces new `GeoEvent` and `RailEntry` objects, so the default
 * shallow compare never matched (item 100). Compare the values the card shows:
 * a row whose title, stamp, seal and freshness are unchanged does not re-render.
 */
export const EventCard = memo(
  EventCardInner,
  (prev, next) =>
    prev.fresh === next.fresh &&
    prev.onOpen === next.onOpen &&
    prev.event.id === next.event.id &&
    prev.event.title === next.event.title &&
    prev.event.when === next.event.when &&
    prev.event.whenLocal === next.event.whenLocal &&
    prev.event.mustSee === next.event.mustSee &&
    prev.event.outlet === next.event.outlet &&
    prev.event.mustSeeReasons.length === next.event.mustSeeReasons.length &&
    prev.event.sources.length === next.event.sources.length,
);

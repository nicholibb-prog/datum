/**
 * Is the desk working? One traffic light and one plain sentence, decided here
 * and nowhere else: /api/status, the alert script and the Jev Command Center all
 * read this answer.
 *
 *   green  working
 *   amber  the page is up to date, but something is missing
 *   red    the headlines on the page are not current
 */
import type { TriageView } from "@/lib/lane-message";

export type Light = "green" | "amber" | "red";

export interface StatusCheck {
  id: "desk" | "sources" | "sorting";
  status: Light;
  message: string;
}

export interface DeskStatus {
  status: Light;
  /** The sentence to show beside the light. */
  reason: string;
  checks: StatusCheck[];
}

/** A few sources are always down somewhere. More than this is worth a look. */
export const FEED_FAIL_LIMIT = 5;
/** About forty poll rounds. A slow build takes seconds, so this is a stopped desk. */
export const DESK_STALE_MS = 10 * 60_000;
/** The first headlines normally arrive within two minutes of starting. */
export const START_LIMIT_MS = 3 * 60_000;

export interface StatusInput {
  /** The first headlines have arrived. */
  warm: boolean;
  /** Time since the page data was last built; null before the first time. */
  ageMs: number | null;
  upMs: number;
  headlines: number;
  /** No source answered at all. */
  stale: boolean;
  sources: number;
  failed: string[];
  synthetic: boolean;
  triage: Pick<TriageView, "state" | "message">;
}

const minutes = (ms: number): string => `${Math.round(ms / 60_000)} minutes`;

function deskCheck(input: StatusInput): StatusCheck {
  const say = (status: Light, message: string): StatusCheck => ({ id: "desk", status, message });
  if (!input.warm) {
    return input.upMs > START_LIMIT_MS
      ? say("red", `No headlines have arrived in the ${minutes(input.upMs)} since Datum started.`)
      : say("amber", "Datum is starting. The first headlines are on their way.");
  }
  if (input.synthetic) return say("green", "Datum is showing sample headlines.");
  if (input.ageMs !== null && input.ageMs > DESK_STALE_MS) return say("red", `The page has not been updated for ${minutes(input.ageMs)}. Restart Datum.`);
  return say("green", `Datum is up to date with ${input.headlines} headlines.`);
}

function sourcesCheck(input: StatusInput): StatusCheck {
  const say = (status: Light, message: string): StatusCheck => ({ id: "sources", status, message });
  if (!input.warm) return say("green", "Sources have not been read yet.");
  if (input.stale) return say("red", "No news source is answering. Check the internet connection. The last headlines are kept.");
  if (input.failed.length > FEED_FAIL_LIMIT) {
    const named = input.failed.slice(0, 5).join(", ");
    return say("amber", `${input.failed.length} of ${input.sources} sources are not answering (${named} and more). Their last headlines are kept.`);
  }
  return say("green", `${input.sources - input.failed.length} of ${input.sources} sources are answering.`);
}

const WORSE: Record<Light, number> = { green: 0, amber: 1, red: 2 };

export function deskStatus(input: StatusInput): DeskStatus {
  const checks: StatusCheck[] = [
    deskCheck(input),
    sourcesCheck(input),
    // Headlines arrive and are labelled by word rules whatever the models do, so
    // a model that is down is never red. Off and paused are the owner's choice.
    { id: "sorting", status: input.triage.state === "down" ? "amber" : "green", message: input.triage.message },
  ];
  const worst = checks.reduce((a, b) => (WORSE[b.status] > WORSE[a.status] ? b : a));
  return { status: worst.status, reason: worst.message, checks };
}

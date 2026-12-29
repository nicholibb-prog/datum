/**
 * The one place that turns a lane failure into a sentence for the page, the
 * status route, the alert and the log.
 */
import type { LaneFailure, LaneHealth, LaneName } from "@/lib/lane-health";

const CLOUD: Record<LaneFailure["kind"], string> = {
  billing: "Claude is out of credit",
  "spend-limit": "Claude has reached the spend limit set on the account",
  auth: "Claude refused the API key",
  rejected: "Claude refused the request",
  rate: "Claude is limiting how often the desk may ask",
  overloaded: "Claude is overloaded",
  timeout: "Claude took too long to answer",
  unreachable: "Claude cannot be reached",
  "no-model": "Claude does not know the model name in CLAUDE_TRIAGE_MODEL",
  memory: "Claude is resting",
  "bad-reply": "Claude sent answers the desk cannot read",
};

const LOCAL: Record<LaneFailure["kind"], string> = {
  billing: "Local model is off",
  "spend-limit": "Local model is off",
  auth: "Local model is off",
  rejected: "Local model refused the request",
  rate: "Local model is busy",
  overloaded: "Local model returned an error",
  timeout: "Local model took too long to answer",
  unreachable: "Local model is off: Ollama is not running on this machine",
  "no-model": "Local model is off: Ollama has no model installed",
  memory: "Local model is resting: this machine is short of memory",
  "bad-reply": "Local model sent an answer the desk cannot read",
};

export function laneMessage(lane: LaneName, failure: LaneFailure): string {
  return (lane === "cloud" ? CLOUD : LOCAL)[failure.kind];
}

export interface LaneView {
  id: LaneName;
  /** ok: in use and answering. idle: ready but not needed. down: refused or did not answer. off: not set up. */
  state: "ok" | "idle" | "down" | "off";
  message: string;
  /** When the trouble began, epoch ms. */
  since: number | null;
  /** When the desk tries the lane again, epoch ms. */
  retryAt: number | null;
}

/** What the page, the status route and the alert say about sorting headlines. */
export interface TriageView {
  /** ok: rows are being sorted. down: the lane in use has failed. paused / off: on purpose. */
  state: "ok" | "down" | "paused" | "off";
  message: string;
  lanes: LaneView[];
}

export interface TriageViewInput {
  health: LaneHealth;
  /** The lane that does the work when nothing is wrong. */
  primary: LaneName;
  /** The local model steps in when the cloud lane is down. */
  fallback: boolean;
  paused: boolean;
  /** Seeded fixture: no model is ever asked. */
  synthetic: boolean;
  budgetSpent: boolean;
  budgetUsd: number;
  /** Why Claude is not used at all, or null when it is set up. */
  claudeOff: "no-key" | "switched-off" | null;
}

/** Added to every trouble line, because the first question is "did I lose anything?" */
export const RULES_STAY = "New headlines keep their word-rule labels until then.";

export function triageView(input: TriageViewInput): TriageView {
  const lanes = [cloudView(input), localView(input)];
  const done = (state: TriageView["state"], message: string): TriageView => ({ state, message, lanes });
  if (input.synthetic) return done("off", "Sample headlines: no model is asked.");
  if (input.paused) return done("paused", "Sorting by model is paused. New headlines keep their word-rule labels.");
  const first = lanes.find((lane) => lane.id === input.primary)!;
  const other = lanes.find((lane) => lane.id !== input.primary)!;
  // Nothing was ever set up: that is a choice, not a fault.
  const local = input.health.get("local");
  if (input.claudeOff && first.id === "local" && !local.lastOkAt && (local.failure?.kind === "unreachable" || local.failure?.kind === "no-model")) {
    return done("off", `No model is set up: ${lowerFirst(lanes[0]!.message)}, and Ollama ${local.failure.kind === "no-model" ? "has no model" : "is not running"}. Headlines are labelled by word rules.`);
  }
  if (first.state !== "down") return done("ok", first.message + ".");
  const helped = input.primary === "cloud" && input.fallback && other.state === "ok";
  return done("down", `${first.message}. ${helped ? "The local model is filling in." : RULES_STAY}`);
}

/** "Claude is off" stays as it is; "The ..." loses its capital in the middle of a sentence. */
function lowerFirst(text: string): string {
  return text.startsWith("Claude") ? text : text[0]!.toLowerCase() + text.slice(1);
}

function downView(id: LaneName, health: LaneHealth): LaneView | null {
  const lane = health.get(id);
  if (!lane.failure) return null;
  return { id, state: "down", message: laneMessage(id, lane.failure), since: lane.since, retryAt: lane.retryAt };
}

function cloudView(input: TriageViewInput): LaneView {
  const view = (state: LaneView["state"], message: string): LaneView => ({ id: "cloud", state, message, since: null, retryAt: null });
  if (input.claudeOff === "no-key") return view("off", "Claude is off: no API key is set");
  if (input.claudeOff === "switched-off") return view("off", "Claude is off: TRIAGE_CLOUD_LANE is set to off");
  if (input.primary !== "cloud") return view("off", "Claude is not in use: the local model is set to do the sorting");
  const down = downView("cloud", input.health);
  if (down) return down;
  if (input.budgetSpent) return view("down", `Today's Claude budget of $${input.budgetUsd.toFixed(2)} is used up, so sorting resumes tomorrow`);
  return view("ok", input.health.get("cloud").lastOkAt ? "Claude is sorting headlines" : "Claude is ready");
}

function localView(input: TriageViewInput): LaneView {
  const view = (state: LaneView["state"], message: string): LaneView => ({ id: "local", state, message, since: null, retryAt: null });
  if (input.primary === "cloud" && !input.fallback) return view("off", "Local model is not in use");
  const down = downView("local", input.health);
  if (down) return down;
  if (input.health.get("local").lastOkAt) return view("ok", "Local model is sorting headlines");
  return input.primary === "local" ? view("ok", "Local model is ready") : view("idle", "Local model is on standby");
}

/**
 * The one place that turns a lane failure into a sentence for the page, the
 * status route, the alert and the log.
 */
import type { LaneFailure, LaneHealth, LaneName } from "@/lib/lane-health";

const CLOUD: Record<LaneFailure["kind"], string> = {
  billing: "DeepSeek is out of credit",
  "spend-limit": "Jev has reached its spending cap, so DeepSeek is resting",
  auth: "DeepSeek refused the API key that Jev holds",
  "no-key": "Jev has no DeepInfra key, so it cannot ask DeepSeek",
  rejected: "DeepSeek refused the request",
  rate: "DeepSeek is limiting how often Jev may ask",
  overloaded: "DeepSeek is overloaded",
  timeout: "DeepSeek took too long to answer",
  unreachable: "Jev cannot reach DeepSeek",
  "no-model": "DeepSeek does not know the model name in Jev",
  memory: "DeepSeek is resting",
  "bad-reply": "DeepSeek sent answers the desk cannot read",
  "not-running": "Jev isn't running, so DeepSeek cannot be asked",
  door: "Jev did not accept Datum's access token",
  "bad-address": "CREW_BASE_URL is not Jev's address on this computer",
  stopped: "Jev's stop switch is on",
  offline: "Jev is switched to offline",
  "handed-over": "Jev gave the headlines to its local model instead of DeepSeek",
  "jev-failed": "Jev could not get an answer from DeepSeek",
};

const LOCAL: Partial<Record<LaneFailure["kind"], string>> = {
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
  return (lane === "cloud" ? CLOUD : LOCAL)[failure.kind] ?? "Local model is off";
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
  /** ENSEMBLE_TRIAGE is set to off: DeepSeek is never asked. */
  cloudOff: boolean;
}

/** Added to every trouble line, because the first question is "did I lose anything?" */
export const RULES_STAY = "Headlines keep arriving, and sorting starts again by itself.";

export function triageView(input: TriageViewInput): TriageView {
  const lanes = [cloudView(input), localView(input)];
  const done = (state: TriageView["state"], message: string): TriageView => ({ state, message, lanes });
  if (input.synthetic) return done("off", "Sample headlines: no model is asked.");
  if (input.paused) return done("paused", "Sorting by model is paused. New headlines keep their word-rule labels.");
  const first = lanes.find((lane) => lane.id === input.primary)!;
  const other = lanes.find((lane) => lane.id !== input.primary)!;
  // Nothing was ever set up: that is a choice, not a fault.
  const local = input.health.get("local");
  if (input.cloudOff && first.id === "local" && !local.lastOkAt && (local.failure?.kind === "unreachable" || local.failure?.kind === "no-model")) {
    return done("off", `No model is set up: ${lanes[0]!.message}, and Ollama ${local.failure.kind === "no-model" ? "has no model" : "is not running"}. Headlines are labelled by word rules.`);
  }
  if (first.state !== "down") return done("ok", first.message + ".");
  const helped = input.primary === "cloud" && input.fallback && other.state === "ok";
  return done("down", `${first.message}. ${helped ? "The local model is filling in." : RULES_STAY}`);
}

function downView(id: LaneName, health: LaneHealth): LaneView | null {
  const lane = health.get(id);
  if (!lane.failure) return null;
  return { id, state: "down", message: laneMessage(id, lane.failure), since: lane.since, retryAt: lane.retryAt };
}

function cloudView(input: TriageViewInput): LaneView {
  const view = (state: LaneView["state"], message: string): LaneView => ({ id: "cloud", state, message, since: null, retryAt: null });
  if (input.cloudOff) return view("off", "DeepSeek is off: ENSEMBLE_TRIAGE is set to off");
  if (input.primary !== "cloud") return view("off", "DeepSeek is not in use: the local model is set to do the sorting");
  const down = downView("cloud", input.health);
  if (down) return down;
  if (input.budgetSpent) return view("down", `Today's DeepSeek budget of $${input.budgetUsd.toFixed(2)} is used up, so sorting resumes tomorrow`);
  return view("ok", input.health.get("cloud").lastOkAt ? "DeepSeek is sorting headlines" : "DeepSeek is ready");
}

function localView(input: TriageViewInput): LaneView {
  const view = (state: LaneView["state"], message: string): LaneView => ({ id: "local", state, message, since: null, retryAt: null });
  if (input.primary === "cloud" && !input.fallback) return view("off", "Local model is not in use");
  const down = downView("local", input.health);
  if (down) return down;
  if (input.health.get("local").lastOkAt) return view("ok", "Local model is sorting headlines");
  return input.primary === "local" ? view("ok", "Local model is ready") : view("idle", "Local model is on standby");
}

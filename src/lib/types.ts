import type { DropLedger } from "@/lib/drop-log";
import type { TriageView } from "@/lib/lane-message";

export type OutletClass =
  | "wire"
  | "broadcaster"
  | "state_outlet"
  | "local_press"
  | "official"
  | "dataset";

export type Layer = "political" | "physical";

export type Corroboration = "single" | "multi";

/**
 * Who called an item (t2411 split): DeepSeek through crew-lite, local Okkin,
 * the legacy rule fallback, or nobody yet (still queued).
 */
export type Classification = "deepseek" | "okkin" | "rules" | "unclassified";

/** One classifier verdict, whichever produced it. */
export interface Triage {
  geo: "yes" | "no" | "unknown";
  category: string;
  countries: string[];
  summary: string;
  /** False when the rule fallback stood in for the model. */
  classified: boolean;
  /** t2411: the model lane that produced this verdict, when one did. */
  classifiedBy?: "deepseek" | "okkin";
  /** t2411: why it went there (private, controversial, ds-fallback). */
  reason?: "private" | "controversial" | "ds-fallback" | null;
}

export interface EventSource {
  outlet: string;
  url: string;
  seenAt: string;
  outletClass: OutletClass;
}

export interface GeoEvent {
  id: string;
  title: string;
  url: string;
  seenAt: string;
  outlet: string;
  outletCountry: string | null;
  outletClass: OutletClass;
  language: string;
  locationName: string | null;
  lat: number | null;
  lon: number | null;
  countryIso3: string | null;
  mentionedIso3: string[];
  themes: string[];
  officialAnchor: boolean;
  corroboration: Corroboration;
  mustSee: boolean;
  mustSeeReasons: string[];
  sources: EventSource[];
  layer: Layer;
  firstSeen: number;
  /**
   * Local Okkin annotation (geo-t2397u). Absent or "unclassified" means the
   * model was down; the item is still shown.
   */
  geo?: "yes" | "no" | "unknown";
  category?: string;
  summary?: string;
  classification?: Classification;
}

export interface RawItem {
  title: string;
  url: string;
  seenAt: string;
  outlet: string;
  outletCountry: string | null;
  outletClass: OutletClass;
  language: string;
  layer: Layer;
  locationName: string | null;
  lat: number | null;
  lon: number | null;
  countryIso3: string | null;
  datasetAlert: boolean;
  /** Classifier verdict for this row, supplied by the poller (t2397). */
  triage?: Triage;
}

export interface FeedHealth {
  id: string;
  label: string;
  ok: boolean;
  error: string | null;
  fetchedAt: number | null;
  count: number;
}

export interface Snapshot {
  events: GeoEvent[];
  /** Anchored items inside the 7-day depth window. Older items are omitted. */
  depth: GeoEvent[];
  fetchedAt: number | null;
  stale: boolean;
  partial: boolean;
  revision: string;
  feeds: FeedHealth[];
  generatedAt: number;
  phase: "fetching" | "settled";
  parsed: number;
  pending: string[];
  synthetic: boolean;
  /** Every run-of-show event before the depth window; the rail is its 24h view. */
  deskOf: GeoEvent[];
  /** t2417: publish -> shown lag, median and p95 over 30 min and 24 h. */
  freshness?: import("@/lib/lag-math").FreshnessReport;
  /** Every parsed item is shown, a logged duplicate, or logged with a reason. */
  ledger: DropLedger;
  /** Last Okkin pass over this item set; null until one has run. */
  okkin: {
    ran: boolean;
    model: string | null;
    error: string | null;
    classified: number;
    unclassified: number;
    itemsPerMinute: number;
    tookMs: number;
    updatedAt: number;
  } | null;
  /** Okkin one-line summaries keyed by event id (empty when Okkin is down). */
  summaries: Record<string, string>;
  /** Whether models are sorting headlines, and if not, why, in plain words. */
  triage?: TriageView;
}

export const CLASS_LABEL: Record<OutletClass, string> = {
  wire: "Wire",
  broadcaster: "Broadcaster",
  state_outlet: "State",
  local_press: "Press",
  official: "Official",
  dataset: "Dataset",
};

export const CLASS_DEFINITION: Record<OutletClass, string> = {
  wire: "Newswire",
  broadcaster: "Broadcaster, public or membership",
  state_outlet: "State-owned or state-established publisher",
  local_press: "Newspaper or news site",
  official: "Government or international organization",
  dataset: "Physical-event dataset",
};

export const REASON_GLOSS: Record<string, string> = {
  reported_fatalities: "Fatalities reported",
  cross_border_strike: "Cross-border strike",
  leadership_removed: "Leadership change",
  coup_or_martial_law: "Coup or martial law",
  sanctions_package: "Sanctions notice",
  territorial_control_claim: "Territorial claim",
  nuclear_or_radiological: "Nuclear or radiological",
  shipping_chokepoint: "Shipping chokepoint",
  treaty_or_recognition_change: "Treaty or recognition",
  export_control_rule: "Export-control rule",
  named_desk: "Named desk",
  market_wide_halt: "Market-wide halt",
  mass_casualty_disaster: "Mass-casualty disaster",
  evacuation_or_embassy_order: "Evacuation or embassy order",
};

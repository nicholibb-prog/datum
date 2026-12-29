import { matchDesks, SEAL_DESKS } from "@/lib/desks";
import { anchored, inDepthWindow, triaged } from "@/lib/depth";
import { reasonsFromTitle } from "@/lib/must-see";
import { mentionCountries } from "@/lib/places";
import { iso3FromFips } from "@/lib/fips";
import { pinMatchesTitle, type PlacePin } from "@/lib/pins";
import { sanitizeTitle } from "@/lib/sanitize";
import { ruleTriage } from "@/lib/classify";
import { eventId, itemId, Ledger, reconcile, type DropLedger, type DuplicateRecord, type RejectedRecord } from "@/lib/drop-log";
import { accountRows, rowKey, type Accounting, type RowKey } from "@/lib/accounting";
import { anchorReason } from "@/lib/anchor";
import type { RailCapInfo } from "@/lib/rail-status";
import type { Classification, Corroboration, EventSource, GeoEvent, RawItem } from "@/lib/types";

/**
 * geo-fix2 (t2390u/t2395u): a rail row may never read as future-dated. Feed
 * stamps ahead of the snapshot clock are clamped to `now`; anything at or
 * before `now` is returned unchanged (same ISO string).
 */
function clampSeenAt(seenAt: string, now: number): string {
  const t = Date.parse(seenAt);
  if (!Number.isFinite(t) || !Number.isFinite(now) || t <= now) return seenAt;
  return new Date(now).toISOString();
}
import { canonicalUrl, listedDomain } from "@/lib/url";
import { redactUrl } from "@/lib/redact";

/** Item 1: a build yields every CHUNK rows so no request waits on the whole pass. */
type Tick = () => void | Promise<void>;
const CHUNK = 64;
/**
 * Item 1: a row-count tick alone made the build slow, not just polite. Each
 * yield is a trip through the event loop's I/O phases, and on a busy desk that
 * trip costs tens of milliseconds; ~500 of them stretched a 1.5 s build past
 * 13 s. Gating the same tick on elapsed synchronous work keeps the stall bound
 * (the budget) while the number of trips scales with CPU, not row count.
 */
const YIELD_BUDGET_MS = 20;
export function makeTicker(tick: Tick, budgetMs = YIELD_BUDGET_MS): Tick {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < budgetMs) return;
    await tick();
    last = performance.now();
  };
}

const DAY = 24 * 60 * 60 * 1000;
const TITLE_WINDOW = 36 * 60 * 60 * 1000;
const CLUSTER_WINDOW = 12 * 60 * 60 * 1000;
const MUST_KEEP = 36 * 60 * 60 * 1000;
/**
 * SPEC.md:8,35: "a side rail of up to 100 political items" and "cap after the
 * window filter ... must-see cards are kept ahead of ordinary ones". One
 * ceiling for the political rail; physical rows are a separate section.
 */
export const RAIL_CAP = 100;
const STOPS = new Set(
  "the a an of in on to and or for with after as at by from its be is are was were that this over into".split(" "),
);
const STEMS = new Set(
  "strike missile sanction election ceasefire killed coup embassy export tanker nuclear treaty drone airstrike shelling".split(" "),
);

interface Prepared extends RawItem {
  canonical: string;
  sources: EventSource[];
  /** Classifier verdict for this row (t2397). */
}

/**
 * What a row's classifier said about it. Okkin annotations win; a row Okkin
 * never reached gets the rule fallback (`classified: false`, so nothing claims
 * a model produced it). Every row has a call, which is what keeps a
 * geopolitics item out of the reject bucket when its headline names no place.
 */
function triageFor(item: RawItem, classification?: Classification) {
  // "deepseek" / "okkin" in the annotation map means a model already produced
  // a verdict for this key; "rules" / "unclassified" means it has not.
  const okkin = classification === undefined ? undefined : item.triage;
  if (okkin) return okkin;
  return { ...ruleTriage(item.title, item.outlet), classified: false };
}

function onRail(event: GeoEvent): boolean {
  if (event.layer === "physical") return true;
  // t2397: a classifier "yes" (Okkin or the rule fallback) keeps the row:
  // that is what "processed by the bulk model" is for. A "no" never does.
  if (event.geo === "yes") return true;
  if (event.themes.length > 0 || event.officialAnchor) return true;
  return event.mustSeeReasons.length > 0;
}

function hashId(value: string): string {
  return eventId(value);
}

/**
 * B9/48: `canonicalUrl` is a regex pipeline (~4-6 calls per row per build) and
 * `hashId` is SHA-256 over it. Neither result changes for a given raw URL, so
 * both are memoised for the process. The cache is bounded: a desk seen for a
 * day is a few thousand URLs, and beyond CANON_CACHE_MAX the oldest entries
 * go (a URL that returns re-computes it once; nothing is lost).
 */
const CANON_CACHE_MAX = 20_000;
const canonCache = new Map<string, string>();
const idCache = new Map<string, string>();

export function canonicalCached(raw: string): string {
  const hit = canonCache.get(raw);
  if (hit !== undefined) return hit;
  const value = canonicalUrl(raw) || raw;
  if (canonCache.size >= CANON_CACHE_MAX) canonCache.delete(canonCache.keys().next().value as string);
  canonCache.set(raw, value);
  return value;
}

function hashIdCached(value: string): string {
  const hit = idCache.get(value);
  if (hit !== undefined) return hit;
  const id = hashId(value);
  if (idCache.size >= CANON_CACHE_MAX) idCache.delete(idCache.keys().next().value as string);
  idCache.set(value, id);
  return id;
}

function stamp(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

function tokensOf(title: string): { tokens: Set<string>; ints: Set<string> } {
  const norm = title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
  const tokens = new Set<string>();
  const ints = new Set<string>();
  for (const part of norm.split(/\s+/)) {
    if (!part) continue;
    if (/^\d+$/.test(part)) {
      ints.add(part);
      tokens.add(part);
      continue;
    }
    if (STOPS.has(part)) continue;
    tokens.add(part);
  }
  return { tokens, ints };
}

/**
 * t2397: tokens, integers and the time stamp were re-parsed for every pair.
 * The real graph (3,800 rows x 3,800) spent most of a 13 s build here, so the
 * same values are now computed once per row and pairs are skipped by stamp.
 */
interface RowTokens {
  tokens: Set<string>;
  ints: Set<string>;
  at: number;
}
const tokenMemo = new WeakMap<Prepared, RowTokens>();

function rowTokens(item: Prepared): RowTokens {
  let hit = tokenMemo.get(item);
  if (!hit) {
    const parsed = tokensOf(item.title);
    hit = { tokens: parsed.tokens, ints: parsed.ints, at: stamp(item.seenAt) };
    tokenMemo.set(item, hit);
  }
  return hit;
}

/** Every raw URL named by a same-URL squad. */
function urlsOf(groups: string[][]): Set<string> {
  const all = new Set<string>();
  for (const squad of groups) for (const url of squad.slice(1)) all.add(url);
  return all;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const token of a) if (b.has(token)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function nearDuplicate(a: Prepared, b: Prepared): boolean {
  if (a.layer !== b.layer) return false;
  const rowA = rowTokens(a);
  const rowB = rowTokens(b);
  if (Math.abs(rowA.at - rowB.at) > TITLE_WINDOW) return false;
  const left = rowA;
  const right = rowB;
  if (left.ints.size > 0 && right.ints.size > 0) {
    if (left.ints.size !== right.ints.size) return false;
    for (const value of left.ints) if (!right.ints.has(value)) return false;
  }
  if (left.tokens.size < 4 || right.tokens.size < 4) return false;
  return jaccard(left.tokens, right.tokens) >= 0.8;
}

function earlier(a: Prepared, b: Prepared): Prepared {
  return stamp(a.seenAt) <= stamp(b.seenAt) ? a : b;
}

function mergePair(a: Prepared, b: Prepared): Prepared {
  const first = earlier(a, b);
  const second = first === a ? b : a;
  const sources = [...first.sources];
  for (const source of second.sources) {
    if (!sources.some((have) => have.url === source.url && have.outlet === source.outlet)) sources.push(source);
  }
  return {
    ...first,
    sources,
    datasetAlert: first.datasetAlert || second.datasetAlert,
    lat: first.lat ?? second.lat,
    lon: first.lon ?? second.lon,
    locationName: first.locationName ?? second.locationName,
    countryIso3: first.countryIso3 ?? second.countryIso3,
  };
}

interface PreparedSet {
  items: Prepared[];
  /** Raw rows with a usable title and canonical URL (duplicates included). */
  indexed: number;
  /** Rows collapsed into an earlier row: near-title groups, for the record list. */
  nearGroups: Prepared[];
  /** Ingested rows merged into an earlier row by identical URL. */
  sameUrlRows: number;
  /** Same-URL squads: [canonical, ...raw sibling URLs]; canonical[0] survives. */
  urlGroups: string[][];
  /** Raw URLs of indexed rows that no squad claimed. */
  unaccountedUrls: string[];
  /** Ingested rows with no usable title or URL; logged, never silently lost. */
  unusable: { title: string; url: string; outlet: string; reason: "no_title_or_url" }[];
  /** Canonical URLs kept as separate rows because the names clashed on country. */
  splitOverCountry: Set<string>;
}

export async function prepareLedger(raw: RawItem[], tick?: Tick): Promise<PreparedSet> {
  const timing = Boolean(process.env.DATUM_TIMING);
  const marks: Record<string, number> = {};
  const mark = (name: string) => { if (timing) marks[name] = performance.now(); };
  const report = (name: string) => {
    if (!timing) return;
    const now = performance.now();
    const order = ["canon", "sort", "groups", "squads"];
    const at = order.indexOf(name);
    const prev = at > 0 ? marks[order[at - 1]!] ?? now : marks.canon ?? now;
    console.error(`    prep ${name} ${(now - prev).toFixed(0)}ms`);
    marks[name] = now;
  };
  mark("canon");
  const byUrl = new Map<string, Prepared>();
  // Rows merged by identical URL; walked after this loop so no single URL can
  // be counted twice (near-title merges re-use a survivor's own raw URL).
  const urlGroups: string[][] = [];
  const bySquad = new Map<string, Set<string>>();
  const indexedUrls = new Set<string>();
  let indexed = 0;
  let sameUrlRows = 0;
  // t2397: rows whose title or URL cannot be used. They are not "shown" and
  // they are not duplicates, so without this counter they vanish from the
  // ledger (the 1,000-row ledger gap). Every one is logged by reason.
  const unusable: { title: string; url: string; outlet: string; reason: "no_title_or_url" }[] = [];
  let scanned = 0;
  for (const item of raw) {
    if (tick && (scanned += 1) % CHUNK === 0) await tick();
    const title = sanitizeTitle(item.title);
    const canonical = canonicalCached(item.url);
    if (!title || !canonical) {
      unusable.push({ title: item.title ?? "", url: item.url ?? "", outlet: item.outlet, reason: "no_title_or_url" });
      continue;
    }
    indexed += 1;
    indexedUrls.add(item.url ?? "");
    const source: EventSource = {
      outlet: item.outlet,
      // Keep the raw URL so a same-URL duplicate is still visible as its own
      // row in the ledger; `canonical` is what the merge key uses.
      url: item.url,
      seenAt: item.seenAt,
      outletClass: item.outletClass,
    };
    const next: Prepared = { ...item, title, url: canonical, canonical, sources: [source] };
    const prev = byUrl.get(canonical);
    if (!prev) byUrl.set(canonical, next);
    else {
      // Keep every distinct source on the surviving row; the row itself is one.
      const merged = mergePair(prev, next);
      byUrl.set(canonical, merged);
      indexedUrls.add(item.url.trim());
      indexedUrls.add(prev.sources[0]!.url);
      const squad = bySquad.get(canonical);
      if (squad) squad.add(item.url.trim());
      else bySquad.set(canonical, new Set([prev.sources[0]!.url, item.url.trim()]));
      sameUrlRows += 1;
    }
  }
  // t2397: sort by time first, then compare only against still-open groups
  // (those seen within TITLE_WINDOW). groups[] stays sorted by `at`, so the
  // earliest open group is known without scanning the closed ones.
  report("canon");
  const sorted = [...byUrl.values()].sort((a, b) => rowTokens(a).at - rowTokens(b).at);
  report("sort");
  const groups: Prepared[] = [];
  const nearGroups: Prepared[] = [];
  // t2397: a near-title pair that names different countries is not a duplicate
  // (the cluster step already refuses those); it is kept as its own row and
  // reported, so consolidation cannot swallow a valid item.
  const splitOverCountry = new Set<string>();
  const countriesOf = (item: Prepared) => mentionCountries(item.title);
  // Item 44: `groups` is sorted by `at` and only rows within TITLE_WINDOW can
  // ever be near-duplicates, so one monotonically advancing cursor retires the
  // closed prefix once. The scan used to start at 0 for every row, which made
  // the whole pass quadratic in the number of retained rows.
  let firstOpen = 0;
  let scannedGroups = 0;
  for (const item of sorted) {
    if (tick && (scannedGroups += 1) % CHUNK === 0) await tick();
    // Original rule: the first surviving group in time order wins.
    let index = -1;
    let splitWith: Prepared | null = null;
    const at = rowTokens(item).at;
    while (firstOpen < groups.length && at - rowTokens(groups[firstOpen]!).at > TITLE_WINDOW) firstOpen += 1;
    for (let k = firstOpen; k < groups.length; k += 1) {
      if (!nearDuplicate(groups[k]!, item)) continue;
      const theirs = countriesOf(groups[k]!);
      const mine = countriesOf(item);
      if (theirs.length > 0 && mine.length > 0 && !theirs.some((iso) => mine.includes(iso))) {
        splitWith ??= groups[k]!;
        continue;
      }
      index = k;
      break;
    }
    if (index === -1 && splitWith) {
      // t2397: the country disagreement is irrelevant once the rows are the
      // same story: the later row becomes a source of the earlier group, so
      // no ingested row is owned by two groups and the row ledger balances.
      const at = groups.indexOf(splitWith);
      nearGroups.push(item);
      groups[at] = mergePair(splitWith, item);
      splitOverCountry.add(item.canonical);
      continue;
    }
    if (index === -1) {
      groups.push(item);
      continue;
    }
    nearGroups.push(item);
    const merged = mergePair(groups[index]!, item);
    // Keep groups[] ordered: the merged row keeps the earlier (first) stamp.
    groups[index] = merged;
  }
  report("groups");
  for (const [canonical, urls] of bySquad) urlGroups.push([canonical, ...urls]);
  report("squads");
  const inSquadAll = urlsOf(urlGroups);
  const unaccountedUrls = [...indexedUrls].filter((url) => url !== "" && !inSquadAll.has(url));
  return { items: groups, indexed, nearGroups, sameUrlRows, urlGroups, unaccountedUrls, unusable, splitOverCountry };
}

function clusterKey(a: Prepared, b: Prepared, countryA: string | null, countryB: string | null): boolean {
  if (a.layer !== b.layer) return false;
  if (countryA && countryB && countryA !== countryB) return false;
  const rowA = rowTokens(a);
  const rowB = rowTokens(b);
  if (Math.abs(rowA.at - rowB.at) > CLUSTER_WINDOW) return false;
  const left = rowA;
  const right = rowB;
  if (left.ints.size > 0 && right.ints.size > 0) {
    if (left.ints.size !== right.ints.size) return false;
    for (const value of left.ints) if (!right.ints.has(value)) return false;
  }
  if (left.tokens.size < 4 || right.tokens.size < 4) return false;
  if (jaccard(left.tokens, right.tokens) < 0.55) return false;
  const shared = [...left.tokens].filter((token) => right.tokens.has(token) && !/^\d+$/.test(token));
  const stems = shared.filter((token) => STEMS.has(token));
  const veryLong = shared.filter((token) => token.length >= 8);
  return stems.length > 0 || veryLong.length > 0;
}

function allowedDomain(url: string, outlet: string): string | null {
  return listedDomain(url, outlet);
}

/** A prepared row with its place/desk resolution (item 52: one pass, one type). */
interface Located {
  item: Prepared;
  names: string[];
  lat: number | null;
  lon: number | null;
  locationName: string | null;
  country: string | null;
  officialAnchor: boolean;
}

interface Permanent {
  events: GeoEvent[];
  duplicates: DuplicateRecord[];
  rejected: Omit<RejectedRecord, "detail">[];
  /** Exact number of ingested rows collapsed as duplicates (one per raw URL). */
  dupTotal: number;
  /** Per-row census: shown, duplicates, rejected, and any row left over. */
  census: Accounting;
  sameUrlRows: number;
  /** t2397: near-title rows kept as their own rows (countries disagreed). */
  splitKept: number;
  splitKeptRows: Omit<DuplicateRecord, "detail" | "kind">[];
  /** t2397: rows that carried no usable title or URL. */
  unusableRows: { title: string; url: string; outlet: string; reason: "no_title_or_url" }[];
}

/**
 * Location and cluster work depends only on the feeds and pins, not on the
 * clock. The poller rebuilds the desk after every refresh, so cache that work
 * against the exact raw/pin arrays instead of re-running the O(n^2) cluster.
 */
const PERMANENT_SLOTS = 4;
// A slot holds the in-flight promise too, so two callers asking for the same
// seed join one build instead of racing two.
const permanent = new Map<string, Permanent | Promise<Permanent>>();

export function resetPermanent(): void {
  permanent.clear();
}

async function permanentFor(raw: RawItem[], pins: PlacePin[], seed?: string, tick?: Tick): Promise<Permanent> {
  // Only an explicit caller-supplied seed is memoised; ad-hoc callers (tests,
  // one-off assembles) always get a fresh build.
  if (seed) {
    const hit = permanent.get(seed);
    if (hit) return hit;
    const flight = locate(raw, pins, tick);
    permanent.set(seed, flight);
    trimPermanent();
    try {
      const result = await flight;
      permanent.set(seed, result);
      return result;
    } catch (error) {
      permanent.delete(seed);
      throw error;
    }
  }
  return locate(raw, pins, tick);
}

function parent(ids: number[], index: number): number {
  let cursor = index;
  while (ids[cursor] !== cursor) cursor = ids[cursor]!;
  return cursor;
}

async function locate(raw: RawItem[], pins: PlacePin[], tick?: Tick): Promise<Permanent> {
  const T0 = process.hrtime.bigint();
  const lap = (name: string) => { if (process.env.DATUM_TIMING) console.error(`  locate ${name} ${Number(process.hrtime.bigint() - T0) / 1e6}ms`); };
  const set = await prepareLedger(raw, tick);
  lap("prepare");
  const prepared = set.items;
  const duplicates: DuplicateRecord[] = [];
  const rejected: Omit<RejectedRecord, "detail">[] = [];
  // t2397: ledger identity is the row as ingested (outlet + RAW url), so a
  // record carries the row's raw URL, not the canonical key the event uses.
  // Recording the canonical URL here is what made the row walk mark 1,000+
  // rejected rows as shown: no raw URL could ever match them.
  const describe = (item: Prepared): Pick<DuplicateRecord, "itemId" | "title" | "url" | "outlet"> => {
    const rawUrl = item.sources.find((source) => source.url.trim())?.url ?? item.url;
    return {
      itemId: itemId({ url: rawUrl }),
      title: item.title,
      url: rawUrl,
      outlet: item.outlet,
    };
  };
  // t2397: `indexedUrls` holds the canonical URLs of every row that survived
  // prepareLedger (same-URL squads and retained rows). Any other ingested row
  // was folded by a near-title merge, and the row that absorbed it is the one
  // whose canonical URL matches. That lookup replaces the quadratic
  // prepared.find that walked every row for every absorbed row.
  const survivorRows = prepared.map((row) => ({ row, tokens: rowTokens(row) }));
  const absorb = (item: Prepared): Prepared => {
    const tokens = rowTokens(item);
    for (const candidate of survivorRows) {
      if (Math.abs(candidate.tokens.at - tokens.at) > TITLE_WINDOW) continue;
      if (nearDuplicate(candidate.row, item)) return candidate.row;
    }
    return item;
  };

  // t2397 lines. Rows are accounted per raw URL. A near-title loser's rows are
  // owned by the surviving row and a repeated raw URL keeps only its earliest
  // occurrence; in every other retained row the earliest occurrence IS the
  // row. A row that is neither owned, nor on the desk, nor rejected would be
  // lost, and the reconciled flag on the ledger catches exactly that.
  for (const item of set.nearGroups) {
    const target = absorb(item);
    for (const source of item.sources) {
      const key = source.url.trim();
      if (!key) continue;
      duplicates.push({ detail: "duplicate", itemId: itemId({ url: key }), title: item.title, url: key, outlet: source.outlet, duplicates: hashIdCached(target.canonical), kind: "near_title" });
    }
  }
  // t2397: a story that arrived twice (identical URL, or the same canonical
  // URL with a tracking tail) is recorded as `same_url` for every raw row
  // beyond the first, even when a third copy later merged by title too.
  for (const squad of set.urlGroups) {
    const [canonical, ...siblings] = squad;
    if (siblings.length === 0) continue;
    const head = prepared.find((row) => row.canonical === canonical);
    for (const key of siblings) {
      const outlet = raw.find((item) => (item.url ?? "").trim() === key)?.outlet ?? head?.outlet ?? "";
      duplicates.push({ detail: "duplicate", itemId: itemId({ url: key }), title: head?.title ?? "", url: key, outlet, duplicates: hashIdCached(canonical), kind: "same_url" });
    }
  }

  const named: string[][] = [];
  for (let i = 0; i < prepared.length; i += 1) {
    if (tick && i % CHUNK === 0) await tick();
    named.push(mentionCountries(prepared[i]!.title));
  }
  lap("named");

  const pinByUrl = new Map<string, PlacePin[]>();
  for (const pin of pins) {
    const key = canonicalCached(pin.url);
    if (!key) continue;
    const list = pinByUrl.get(key) ?? [];
    list.push(pin);
    pinByUrl.set(key, list);
  }

  const located: Located[] = [];
  for (let index = 0; index < prepared.length; index += 1) {
    if (tick && index % CHUNK === 0) await tick();
    const item = prepared[index]!;
    const names = named[index] ?? [];
    let lat = item.lat;
    let lon = item.lon;
    let locationName = item.locationName;
    let country = item.countryIso3;
    if (lat == null || lon == null) {
      const candidates = pinByUrl.get(item.canonical) ?? [];
      const pin = candidates.find((candidate) => pinMatchesTitle(candidate, item.title, names));
      if (pin) {
        lat = pin.lat;
        lon = pin.lon;
        locationName = pin.name || locationName;
        const pinIso = iso3FromFips(pin.fips);
        if (!country && pinIso) country = pinIso;
      }
    }
    if (!country && names.length === 1) country = names[0] ?? null;
    const officialAnchor = names.length === 0 && !country && item.outletClass === "official" && Boolean(item.outletCountry);
    located.push({ item, names, lat, lon, locationName, country, officialAnchor });
  }


  lap("located");
  const ids = located.map((_, index) => index);
  // The rows are sorted by time; only pairs inside the 12 h window can ever
  // pass clusterKey, so scan that window instead of the whole square.
  for (let i = 0; i < located.length; i += 1) {
    if (tick && i % CHUNK === 0) await tick();
    const left = located[i]!;
    const leftAt = rowTokens(left.item).at;
    for (let j = i + 1; j < located.length; j += 1) {
      const right = located[j]!;
      if (rowTokens(right.item).at - leftAt > CLUSTER_WINDOW) break;
      if (!clusterKey(left.item, right.item, left.country, right.country)) continue;
      const a = parent(ids, i);
      const b = parent(ids, j);
      if (a !== b) ids[b] = a;
    }
  }
  lap("clustered");
  const members = new Map<number, number[]>();
  located.forEach((_, index) => {
    const root = parent(ids, index);
    const list = members.get(root) ?? [];
    list.push(index);
    members.set(root, list);
  });

  const events: GeoEvent[] = [];
  for (let index = 0; index < located.length; index += 1) {
    if (tick && index % CHUNK === 0) await tick();
    const row = located[index]!;
    const root = parent(ids, index);
    const group = members.get(root) ?? [index];
    const sources: EventSource[] = [];
    for (const member of group) {
      for (const source of located[member]!.item.sources) {
        if (!sources.some((have) => have.url === source.url && have.outlet === source.outlet)) sources.push(source);
      }
    }
    const domains = new Set<string>();
    for (const source of sources) {
      const domain = allowedDomain(source.url, source.outlet);
      if (domain) domains.add(domain);
    }
    const corroboration: Corroboration = domains.size >= 2 ? "multi" : "single";
    const reasons = new Set(reasonsFromTitle(row.item.title));
    if (row.item.datasetAlert) reasons.add("mass_casualty_disaster");
    const themes = matchDesks(row.item.title);
    if (themes.some((id) => SEAL_DESKS.has(id))) reasons.add("named_desk");
    const bareCasualty =
      !row.item.datasetAlert &&
      themes.length === 0 &&
      reasons.size > 0 &&
      [...reasons].every((reason) => reason === "reported_fatalities" || reason === "mass_casualty_disaster");
    const official = sources.some((source) => source.outletClass === "official");
    // Must-see needs a country or a desk. The official-outlet
    // lane anchors a row on the rail but, on its own, does not seal a
    // material-word title ("Notice of OFAC Sanctions Action") with neither.
    const placeOrDesk = row.names.length > 0 || Boolean(row.country) || themes.length > 0;
    // Outlet badges (two outlets carrying the same notice, or an official
    // source) only count on a row that also names a place or a desk.
    const corroborated = corroboration === "multi" && placeOrDesk;
    // SPEC.md:26-35: a seal needs the material rule plus one of official /
    // two listed domains / dataset alert. A triage verdict is an overlay that
    // annotates the row (and can anchor the depth shell); it never seals one
    // on its own, however confident the model is.
    const gate =
      reasons.size > 0 && !bareCasualty && (row.item.datasetAlert || corroborated || (official && placeOrDesk));
    const id = hashIdCached(row.item.canonical);
    const triage = row.item.triage;
    const classification: Classification = triage ? (triage.classified ? (triage.classifiedBy ?? "local") : "rules") : "unclassified";
    events.push({
      id,
      title: row.item.title,
      url: row.item.url,
      seenAt: row.item.seenAt,
      outlet: row.item.outlet,
      outletCountry: row.item.outletCountry,
      outletClass: row.item.outletClass,
      language: row.item.language,
      locationName: row.locationName,
      lat: row.lat,
      lon: row.lon,
      countryIso3: row.country,
      mentionedIso3: row.names,
      themes,
      officialAnchor: row.officialAnchor,
      corroboration,
      mustSee: gate,
      mustSeeReasons: [...reasons],
      sources,
      layer: row.item.layer,
      firstSeen: 0,
      geo: triage?.geo,
      category: triage?.category,
      summary: triage?.summary,
      classification,
    });
  }

  // geo-fix2 (t2390u): this loop used to run twice (once over `prepared.find`,
  // once over `byId`) and pushed the same rejection into the ledger twice, so
  // every non-geopolitical item counted as two and ingest never reconciled.
  // t2397: one row per canonical URL is all prepareLedger keeps, so rows that
  // shared a canonical URL were compared by canonical in the first version of
  // this loop and the rest were never described. Events carry that key, so the
  // lookup is exactly that set; compiled once, not per row.
  const byId = new Map(prepared.map((row) => [hashIdCached(row.canonical), row]));
  const rejectedRows = [];
  const splitKeptRows: Omit<DuplicateRecord, "detail" | "kind">[] = [];
  const splitDescribe = (item: Prepared): Omit<DuplicateRecord, "detail" | "kind"> => ({
    ...describe(item),
    duplicates: hashIdCached(item.canonical),
  });
  for (const event of events) {
    const head = byId.get(event.id);
    if (!head) continue;
    const keptSplit = set.splitOverCountry.has(event.id);
    const triage = head.triage;
    // t2397: a classifier (Okkin, or the rule fallback that stands in for it)
    // has seen every row. Its "yes" is an anchor of its own: a geopolitics item
    // whose headline names no country is no longer rejected for that alone.
    // Its "no" is recorded with a reason. Rows with neither call fall through
    // to the place/desk/material rules exactly as before.
    const triagedGeo = triage?.geo === "yes";
    // t2411: only the legacy rule fallback may reject on a "no". A model
    // verdict (DeepSeek or Okkin) is kept as `classification: no` with its tag:
    // Okkin is paid for on every private/controversial item, so the row must
    // reach the desk instead of being dropped in the reject pass.
    const triagedOut = triage?.geo === "no" && triage.classified === false;
    const reason = keptSplit
      ? null
      : triagedOut
        ? "classified_not_geopolitical"
        : anchorReason({
            layer: head.layer,
            // t2411: a model "yes" keeps the row (classification: yes).
            mentioned: triagedGeo ? ["triaged"] : event.mentionedIso3,
            country: event.countryIso3,
            themes: event.themes,
            reasons: event.mustSeeReasons,
            datasetAlert: head.datasetAlert,
            title: event.title,
          });
    if (reason) rejectedRows.push({ ...describe(head), reason });
    if (keptSplit) splitKeptRows.push(splitDescribe(head));
  }
  lap("events");
  rejected.push(...rejectedRows);
  // t2397: the set above holds row ids (hash of the raw URL); events are keyed
  // by canonical URL, so it never matched. That is why rows the reject pass had
  // just described stayed on the desk as well as in the ledger.
  // A rejected row still becomes an event: it is how the depth shells and the
  // ledger stay inspectable. Only the desk filter below removes it.
  for (const row of rejectedRows) (row as { canonical?: string }).canonical = canonicalCached(row.url);

  // t2397 row ledger: one account per ingested ROW (outlet + raw URL), never
  // per event, so the totals can be checked against the parser output:
  //   duplicates  the identity arrived twice, or the row was merged into an
  //               earlier row by canonical URL or by near-title (it is listed
  //               with the id of the row that absorbed it),
  //   rejected    the reject pass described this row, with a reason,
  //   shown       every other row: the event it became (or merged into) is on
  //               the desk. These are the rows behind `deskOf`.
  // `accountRows` visits every ingested row exactly once, so the three buckets
  // add up to `ingested` and nothing is left to be "lost".
  // Identity is outlet + RAW url. `rejectedRows` still carries it; `rejected`
  // holds the canonical URL that went into the ledger, so it cannot be used.
  const rejectedKeys = new Set(rejectedRows.map((row) => rowKey(row.outlet, row.url)));
  const rejectedCanon = new Set(rejectedRows.map((row) => (row as { canonical?: string }).canonical ?? canonicalCached(row.url)));
  const deskEvents = events.filter((event) => !rejectedCanon.has(event.id));
  const deskUrls = new Set<string>();
  for (const event of deskEvents) {
    deskUrls.add(event.url.trim());
    for (const source of event.sources) deskUrls.add(source.url.trim());
  }
  // t2397: the buckets come from `accountRows`, the function the ledger
  // identity is unit-tested against (src/lib/accounting.test.ts). This build is
  // its one caller, so the tested function is the running one; a divergence
  // between the walk and the ledger shows up as `lost` rows and a false
  // `reconciled` flag, not as a comment nobody executes.
  const usableRows: RowKey[] = [];
  let unusableRowCount = 0;
  for (const row of raw) {
    const url = (row.url ?? "").trim();
    // prepareLedger lists these as `unusable`; a row with no URL can never be
    // shown or rejected by identity, so it is booked as a duplicate row (the
    // behaviour the walk has always had) and the identity still balances.
    if (!url) {
      unusableRowCount += 1;
      continue;
    }
    usableRows.push({ outlet: row.outlet, url });
  }
  const accounting = accountRows({ ingested: usableRows, surviving: [...deskUrls], rejected: [...rejectedKeys] });
  for (const row of accounting.lost.slice(0, 20)) console.error(`datum ledger lost row outlet=${row.outlet} url=${redactUrl(row.url)}`);
  if (accounting.lost.length > 20) console.error(`datum ledger lost ${accounting.lost.length - 20} more rows (first 20 above)`);
  const census: Accounting = {
    ...accounting,
    ingested: raw.length,
    duplicates: accounting.duplicates + unusableRowCount,
  };
  if (process.env.DATUM_TRACE) console.log("TRACE", JSON.stringify(events.map((e) => [e.title, e.id, e.layer, e.mustSee, e.mentionedIso3])));
  return {
    events,
    duplicates,
    rejected,
    census,
    dupTotal: census.duplicates,
    sameUrlRows: set.sameUrlRows,
    splitKept: splitKeptRows.length,
    splitKeptRows,
    unusableRows: set.unusable,
  };
}

/** Keeps the memo at PERMANENT_SLOTS entries, oldest first. */
function trimPermanent(): void {
  while (permanent.size > PERMANENT_SLOTS) {
    const oldest = permanent.keys().next().value;
    if (oldest == null) break;
    permanent.delete(oldest);
  }
}

/** Anchored by place/desk, or called geopolitical by Okkin / the rule fallback. */
function anchoredE(event: GeoEvent): boolean {
  return anchored(event) || triaged({ triageGeo: event.geo === "yes" });
}

export interface Desk {
  rail: GeoEvent[];
  depth: GeoEvent[];
  /** Every run-of-show event (rail plus physical), before the depth window and
   * before the 100-row rail cap, so a capped row still gets its triage call. */
  deskOf: GeoEvent[];
  /** The ledger plus SPEC.md:8,35's rail split (kept vs held by the cap). */
  ledger: DropLedger & { rail: RailCapInfo };
}

export async function buildDesk(
  raw: RawItem[],
  pins: PlacePin[],
  now: number,
  prevFirstSeen?: Map<string, number>,
  memoSeed?: string,
  annotations?: Map<string, Classification>,
  tick?: Tick,
): Promise<Desk> {
  const start = process.hrtime.bigint();
  // t2397: the classifier's calls are part of the build, not a decoration on
  // the rail, so a row's verdict can keep it (or reject it) and every row is
  // processed by Okkin or by the rule fallback, never by neither. Item 1: this
  // loop is the largest single phase (~205 ms at 4.4k), so it yields too.
  const anon = annotations?.size ? annotations : null;
  const triaged: RawItem[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (tick && i % CHUNK === 0) await tick();
    const item = raw[i]!;
    const classification = anon?.get(hashIdCached(canonicalCached(item.url)));
    triaged.push({ ...item, triage: triageFor(item, classification) });
  }
  const permanent = await permanentFor(triaged, pins, memoSeed, tick);
  const tLocate = process.hrtime.bigint();
  const events = permanent.events.map((event) => ({
    ...event,
    // geo-fix2 (t2390u/t2395u): rail-boundary future clamp. A feed can stamp an
    // item minutes ahead of our clock (Jerusalem Post did on 2026-11-16);
    // unclamped it sorts above every live row and reads as "in the future".
    // parse-feed.ts clamps at fetch time; this also covers items already in
    // the bag and any caller that passed a stale `now`.
    seenAt: clampSeenAt(event.seenAt, now),
    firstSeen: prevFirstSeen?.get(event.id) ?? now,
  }));

  // t2397: mustSee is already tiered inside locate(); the second pass that
  // used to run here recomputed it over a shrunken pool every build (13 s
  // builds, double-counted depth corroboration). One tiering, once.
  const sealed = events;

  const fresh = sealed.filter((event) => {
    const t = stamp(event.seenAt);
    if (!t) return false;
    const inDay = now - t <= DAY;
    const inKeep = event.mustSee && now - t <= MUST_KEEP;
    if (!inDay && !inKeep) return false;
    return onRail(event);
  });
  const byTime = (a: GeoEvent, b: GeoEvent) => stamp(b.seenAt) - stamp(a.seenAt);
  const order = (list: GeoEvent[]) => {
    const must = list.filter((event) => event.mustSee).sort(byTime);
    const rest = list.filter((event) => !event.mustSee).sort(byTime);
    return [...must, ...rest];
  };
  // SPEC.md:8,35: the rail holds up to 100 political rows, capped AFTER the
  // window filter above. The cap is volume, not importance: must-see rows are
  // ordered ahead of ordinary ones so a seal is never cut for a routine row.
  // SPEC.md:18: no listed source is hidden and no outlet is ranked or capped;
  // a prolific wire keeps every row inside the 100-row volume ceiling. Physical
  // rows (quakes, storms) have their own section and no part in that ceiling.
  // `deskOf` stays uncapped: a row held by the volume cap is still in the depth
  // shells and still owed a triage call.
  const political = order(fresh.filter((event) => event.layer === "political"));
  const railPolitical = political.slice(0, RAIL_CAP);
  const physical = fresh.filter((event) => event.layer === "physical").sort(byTime);
  const rail = [...railPolitical, ...physical];
  const railCap: RailCapInfo = {
    cap: RAIL_CAP,
    kept: railPolitical.length,
    held: political.length - railPolitical.length,
  };
  const depth = sealed
    .filter((event) => inDepthWindow(event.seenAt, now) && (anchoredE(event)))
    .sort(byTime);
  // t2397: the reject set holds row ids (hash of the raw URL) while events are
  // keyed by canonical URL, so this filter never matched and rows the reject
  // pass had just described stayed on the desk as well as in the ledger. The
  // reject pass now records each row's canonical key; match on that.
  const rejectedCanon = new Set(
    permanent.rejected.map((row) => row.canonical ?? hashIdCached(canonicalCached(row.url))),
  );
  const deskOf = order(sealed.filter((event) => !rejectedCanon.has(event.id)));
  if (process.env.DATUM_TIMING) {
    const end = process.hrtime.bigint();
    console.error(`datum build ms locate=${Number(tLocate - start) / 1e6} total=${Number(end - start) / 1e6} rows=${raw.length}`);
  }
  // The ledger's `shown` is the desk population (rail + depth), so it can
  // exceed the rail ceiling. Carry the cap split beside it: ledgerLine then
  // says how many rows the rail shows and how many the cap holds back,
  // instead of presenting the desk count as if every row were on the rail.
  const ledger = ledgerFor(raw.length, deskOf, permanent) as DropLedger & { rail: RailCapInfo };
  ledger.rail = railCap;
  return { rail, depth, deskOf, ledger };
}

/**
 * Accounts for every ingested ROW: shown (its URL still reaches the desk),
 * duplicate (it merged into another row, with that row's id), or rejected
 * (with a reason). `census` counts rows; the record lists below it are the
 * capped, human-readable detail. Ingested equals shown + duplicates +
 * rejected by construction, and `reconciled` proves it per build.
 */
function ledgerFor(ingested: number, deskOf: GeoEvent[], permanent: Permanent): DropLedger {
  const ledger = new Ledger();
  ledger.start(ingested);
  for (const record of permanent.duplicates) ledger.duplicate(record);
  // Rows kept apart on country basis: kept on the desk, and listed with the
  // reason `kept_split_country` instead of being reported as a merge.
  const split = permanent.splitKeptRows;
  ledger.keptSplit(split);
  for (const record of permanent.rejected) ledger.reject(record);
  const census = permanent.census;
  ledger.keep(census.shown);
  ledger.splitKept(split.length);
  // The census is authoritative; the record lists are capped for memory.
  ledger.duplicateTotal(census.duplicates);
  ledger.rejectedTotal(census.rejected);
  ledger.rejectedRows(permanent.rejected.length);
  const summary = ledger.finish();
  if (deskOf.length === 0 && ingested > 0) console.error("datum ledger empty desk despite ingested rows");
  return { ...summary, reconciled: reconcile(ingested, summary.shown, summary.duplicates, summary.rejected) && census.reconciled };
}

export async function assemble(
  raw: RawItem[],
  pins: PlacePin[],
  now: number,
  prevFirstSeen?: Map<string, number>,
  memoSeed?: string,
  tick?: Tick,
): Promise<GeoEvent[]> {
  return (await buildDesk(raw, pins, now, prevFirstSeen, memoSeed, undefined, tick)).rail;
}

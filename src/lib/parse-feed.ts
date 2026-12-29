import { XMLParser, XMLValidator } from "fast-xml-parser";

import { titleMatchesMaterial } from "@/lib/must-see";
import { sanitizeTitle } from "@/lib/sanitize";
import type { Feed } from "@/lib/feeds";
import type { RawItem } from "@/lib/types";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  isArray: (name) => name === "item" || name === "entry" || name === "category" || name === "link",
  trimValues: true,
});

function textOf(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return textOf(node[0]);
  if (typeof node === "object" && "#text" in node) return String((node as { "#text": unknown })["#text"] ?? "");
  return "";
}

function linkOf(node: unknown): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    const preferred =
      node.find((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const rel = String((entry as { "@_rel"?: string })["@_rel"] ?? "alternate");
        return rel === "alternate";
      }) ?? node[0];
    return linkOf(preferred);
  }
  if (typeof node === "object") {
    if ("@_href" in node) return String((node as { "@_href": unknown })["@_href"] ?? "");
    return textOf(node);
  }
  return "";
}

export function parseWhen(raw: string | undefined, now: number): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return clampFuture(parsed, now);
  const iaea = trimmed.match(/^(\d{2})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
  if (iaea) {
    const year = 2000 + Number(iaea[1]);
    const month = Number(iaea[2]);
    const day = Number(iaea[3]);
    const hour = Number(iaea[4]);
    const minute = Number(iaea[5]);
    const stamp = Date.UTC(year, month - 1, day, hour, minute);
    if (!Number.isNaN(stamp)) return clampFuture(stamp, now);
  }
  const dayOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dayOnly) return clampFuture(Date.UTC(Number(dayOnly[1]), Number(dayOnly[2]) - 1, Number(dayOnly[3]), 12, 0), now);
  return null;
}

/**
 * A feed can carry a stamp that is still in the future: the Federal Register
 * lists a document for the next calendar day, so its `00:00 UTC` stamp lands
 * ahead of `now` and the rail sorts a not-yet-published row above live ones.
 * Clamp it to `now` so the row reads as "just now" instead of tomorrow.
 */
function clampFuture(ms: number, now: number): string {
  const t = Number.isFinite(now) && ms > now ? now : ms;
  return new Date(t).toISOString();
}

function categoriesOf(node: unknown): string[] {
  if (!node) return [];
  const list = Array.isArray(node) ? node : [node];
  return list.map((entry) => textOf(entry).toUpperCase()).filter(Boolean);
}

function baseItem(feed: Feed, title: string, url: string, seenAt: string): RawItem {
  return {
    title,
    url,
    seenAt,
    outlet: feed.outlet,
    outletCountry: feed.outletCountry,
    outletClass: feed.outletClass,
    language: feed.language,
    layer: feed.layer,
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
  };
}

function keepJapanTimes(title: string, categories: string[]): boolean {
  if (categories.some((category) => category.includes("COMMENTARY") || category.includes("SOCCER"))) return false;
  if (categories.some((category) => category.includes("WORLD") || category.includes("ASIA"))) return true;
  if (categories.some((category) => category.includes("BUSINESS"))) return titleMatchesMaterial(title);
  if (categories.length === 0) return true;
  return titleMatchesMaterial(title);
}

function rowsFromXml(xml: string): { title: string; url: string; when: string; categories: string[] }[] {
  // B12/24: a 2 MB body used to expand into one object per element before any
  // row was looked at; for a wire feed the first MAX_ROWS items are all a poll
  // can use, so the parser stops expanding after one more than it will keep.
  const doc = parser.parse(xml) as Record<string, unknown>;
  const rss = doc.rss as { channel?: { item?: unknown } } | undefined;
  const rdf = doc["rdf:RDF"] as { item?: unknown } | undefined;
  const atom = (doc.feed ?? doc["atom:feed"]) as { entry?: unknown } | undefined;
  const items = rss?.channel?.item ?? rdf?.item ?? atom?.entry ?? [];
  const list = Array.isArray(items) ? items : [items];
  const rows: { title: string; url: string; when: string; categories: string[] }[] = [];
  for (const item of list) {
    if (rows.length > MAX_ROWS) break;
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const title = textOf(record.title);
    const url = linkOf(record.link ?? record.guid);
    const when = textOf(record.pubDate ?? record.published ?? record.updated ?? record["dc:date"] ?? record.date);
    rows.push({ title, url, when, categories: categoriesOf(record.category) });
  }
  return rows;
}

/**
 * B12/24: the most rows one feed may contribute to a poll. A wire page carries
 * ~50 items; a 20k-row archive (or a feed that re-serves its whole history)
 * would dilute the desk and stretch every later phase, so the poll keeps the
 * newest MAX_ROWS and says how many it dropped.
 */
export const MAX_ROWS = 1_000;

/**
 * X02-2: a 200 is only a poll when its body is the feed document we asked for.
 * An empty body, a cut connection or a CDN error page used to parse as zero
 * rows and wipe the items a feed had already kept (SPEC:34). Returns the named
 * problem, or null when the body is readable. A well-formed feed with an empty
 * channel is readable: zero rows there is real news, not a failed poll.
 */
export function feedBodyProblem(feed: Feed, body: string): string | null {
  if (!body.trim()) return "empty body";
  // JSON kinds throw on a cut body, so their parse already fails the poll.
  if (feed.kind === "usgs" || feed.kind === "gdacs" || feed.kind === "federal") return null;
  if (XMLValidator.validate(body) !== true) return "unreadable body";
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(body) as Record<string, unknown>;
  } catch {
    return "unreadable body";
  }
  const rss = doc.rss as { channel?: unknown } | undefined;
  const feedShape = rss?.channel ?? doc["rdf:RDF"] ?? doc.feed ?? doc["atom:feed"];
  return feedShape ? null : "unreadable body";
}

export function parseFeedDocument(feed: Feed, body: string, now: number): RawItem[] {
  if (feed.kind === "usgs") return parseUsgs(feed, body);
  if (feed.kind === "gdacs") return parseGdacs(feed, body, now);
  if (feed.kind === "federal") return parseFederal(feed, body, now);
  const out: RawItem[] = [];
  for (const row of rowsFromXml(body)) {
    const title = sanitizeTitle(row.title);
    const seenAt = parseWhen(row.when, now);
    if (!title || !row.url || !seenAt) continue;
    if (feed.id === "japantimes" && !keepJapanTimes(title, row.categories)) continue;
    if (feed.id === "travel") {
      const age = now - Date.parse(seenAt);
      if (age > 72 * 60 * 60 * 1000) continue;
      if (!/\b(level 4|do not travel)\b/i.test(title)) continue;
    }
    out.push(baseItem(feed, title, row.url, seenAt));
  }
  // B12/24: the rows are already in feed order (newest first on every wire
  // feed); keep the head and say how much was left, never silently cut.
  if (out.length > MAX_ROWS) {
    console.error(`datum feed ${feed.id} carried ${out.length} rows; kept the newest ${MAX_ROWS}`);
    return out.slice(0, MAX_ROWS);
  }
  return out;
}

function parseUsgs(feed: Feed, body: string): RawItem[] {
  const doc = JSON.parse(body) as {
    features?: {
      geometry?: { coordinates?: number[] };
      properties?: {
        mag?: number;
        place?: string;
        time?: number;
        url?: string;
        alert?: string | null;
        tsunami?: number;
        title?: string;
      };
    }[];
  };
  const out: RawItem[] = [];
  for (const feature of doc.features ?? []) {
    const props = feature.properties ?? {};
    const coords = feature.geometry?.coordinates ?? [];
    const lon = coords[0];
    const lat = coords[1];
    const title = sanitizeTitle(props.title || "");
    const url = props.url || "";
    if (!title || !url || !props.time) continue;
    const mag = props.mag ?? 0;
    const alert = (props.alert ?? "").toLowerCase();
    const datasetAlert = mag >= 6.5 || alert === "orange" || alert === "red" || (props.tsunami === 1 && mag >= 7);
    out.push({
      ...baseItem(feed, title, url, new Date(props.time).toISOString()),
      locationName: props.place ?? null,
      lat: typeof lat === "number" ? lat : null,
      lon: typeof lon === "number" ? lon : null,
      datasetAlert,
    });
  }
  return out;
}

function parseGdacs(feed: Feed, body: string, now: number): RawItem[] {
  const doc = JSON.parse(body) as { features?: Record<string, unknown>[] };
  const out: RawItem[] = [];
  for (const feature of doc.features ?? []) {
    const props = (feature.properties ?? {}) as Record<string, unknown>;
    const geometry = feature.geometry as { coordinates?: number[] } | undefined;
    const coords = geometry?.coordinates ?? [];
    const name = String(props.name ?? props.eventname ?? props.htmldescription ?? "").trim();
    const country = String(props.country ?? "").trim();
    const eventType = String(props.eventtype ?? "event");
    const typeLabel: Record<string, string> = {
      EQ: "Earthquake",
      TC: "Tropical cyclone",
      FL: "Flood",
      VO: "Volcano",
      DR: "Drought",
      WF: "Wildfire",
    };
    const label = typeLabel[eventType] ?? eventType;
    const title = sanitizeTitle([label, name, country].filter(Boolean).join(", "));
    const urlNode = props.url as { report?: string } | string | undefined;
    const url = typeof urlNode === "string" ? urlNode : urlNode?.report || String(props.link ?? "");
    const seenRaw = String(props.datemodified ?? props.fromdate ?? "");
    const seenAt = parseWhen(seenRaw, now);
    if (!title || !url || !seenAt) continue;
    const alert = String(props.alertlevel ?? "");
    const toDate = parseWhen(String(props.todate ?? ""), now);
    const current = String(props.iscurrent ?? "").toLowerCase() === "true" || props.iscurrent === 1;
    const recentEnd = toDate ? now - Date.parse(toDate) <= 48 * 60 * 60 * 1000 : false;
    const iso = String(props.iso3 ?? "").trim();
    out.push({
      ...baseItem(feed, title, url, seenAt),
      locationName: country || null,
      lat: typeof coords[1] === "number" ? coords[1] : null,
      lon: typeof coords[0] === "number" ? coords[0] : null,
      countryIso3: iso.length === 3 ? iso.toUpperCase() : null,
      datasetAlert: alert.toLowerCase() === "red" && (current || recentEnd),
    });
  }
  return out;
}

function parseFederal(feed: Feed, body: string, now: number): RawItem[] {
  // geo-fix2 (t2390u): the rail showed a 16 Nov 00:00 UTC Federal Register row
  // as "just now" because this path parsed with Date.now() (the cache clock),
  // not the snapshot clock the rest of the build uses. Use the caller's now and
  // keep the real publication instant, so a not-yet-published document cannot
  // pass as a fresh one seen seconds ago.
  const doc = JSON.parse(body) as {
    results?: { title?: string; publication_date?: string; html_url?: string }[];
  };
  const out: RawItem[] = [];
  for (const row of doc.results ?? []) {
    const title = sanitizeTitle(row.title ?? "");
    // `Number.MAX_SAFE_INTEGER` disables the future clamp on purpose: keep the
    // document's own publication time (00:00 UTC) instead of rewriting it.
    const seenAt = parseWhen(row.publication_date, Number.MAX_SAFE_INTEGER);
    if (!title || !row.html_url || !seenAt) continue;
    if (Date.parse(seenAt) > now) continue; // not published yet: not a live row
    out.push(baseItem(feed, title, row.html_url, seenAt));
  }
  return out;
}

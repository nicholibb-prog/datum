import { fipsCountryName, iso3FromFips } from "@/lib/fips";

export interface PlacePin {
  url: string;
  lat: number;
  lon: number;
  name: string;
  fips: string;
  adm1: string;
  geoType: number;
  eventId: string;
  addedAt: number | null;
}

const AMBIGUOUS = new Set(["petersburg", "georgia", "sudan", "china"]);

export function placeTokens(name: string): string[] {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 4);
}

export function pinMatchesTitle(pin: PlacePin, title: string, mentioned: string[]): boolean {
  if (pin.geoType !== 3 && pin.geoType !== 4) return false;
  if (!Number.isFinite(pin.lat) || !Number.isFinite(pin.lon)) return false;
  if (pin.lat < -90 || pin.lat > 90 || pin.lon < -180 || pin.lon > 180) return false;
  if (pin.lat === 0 && pin.lon === 0) return false;
  const pinIso = iso3FromFips(pin.fips);
  if (mentioned.length === 1 && pinIso && pinIso !== mentioned[0]) return false;
  const folded = title.normalize("NFKC").toLowerCase();
  const locality = pin.name.split(",")[0] ?? pin.name;
  const tokens = placeTokens(locality);
  const hit = tokens.find((token) => folded.includes(token));
  if (!hit) return false;
  if (!AMBIGUOUS.has(hit)) return true;
  const country = fipsCountryName(pin.fips);
  const adm = pin.adm1.normalize("NFKC").toLowerCase();
  const extras = [country, adm].filter((value): value is string => Boolean(value && value.length >= 4));
  return extras.some((value) => folded.includes(value));
}

export function gdeltStamp(raw: string): number | null {
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
}

function field(cols: string[], indexFromEnd: number): string {
  return (cols[cols.length - indexFromEnd] ?? "").trim();
}

export function pinsFromExport(tsv: string): PlacePin[] {
  const pins: PlacePin[] = [];
  for (const line of tsv.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 61) continue;
    const geoType = Number(field(cols, 10));
    const name = field(cols, 9);
    const fips = field(cols, 8);
    const adm1 = field(cols, 7);
    const lat = Number(field(cols, 5));
    const lon = Number(field(cols, 4));
    const url = field(cols, 1);
    const eventId = (cols[0] ?? "").trim();
    if (!url || !eventId) continue;
    pins.push({ url, lat, lon, name, fips, adm1, geoType, eventId, addedAt: gdeltStamp(field(cols, 2)) });
  }
  return pins;
}

export function mentionUrls(tsv: string): { eventId: string; url: string }[] {
  const rows: { eventId: string; url: string }[] = [];
  for (const line of tsv.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 6) continue;
    const eventId = (cols[0] ?? "").trim();
    const url = (cols[5] ?? "").trim();
    if (eventId && url) rows.push({ eventId, url });
  }
  return rows;
}

export function expandPins(pins: PlacePin[], mentions: { eventId: string; url: string }[]): PlacePin[] {
  const byEvent = new Map<string, PlacePin>();
  for (const pin of pins) {
    if (!byEvent.has(pin.eventId)) byEvent.set(pin.eventId, pin);
  }
  const out = [...pins];
  for (const mention of mentions) {
    const pin = byEvent.get(mention.eventId);
    if (!pin) continue;
    out.push({ ...pin, url: mention.url });
  }
  return out;
}

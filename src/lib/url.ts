const TRACKING = /^(utm_|at_medium$|at_campaign$|maca$|traffic_source$)/i;

const MULTI_TLD = new Set(["uk", "au", "br", "jp", "za", "tr", "tw", "il", "kr", "nz", "ua"]);
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "or", "ne"]);

export function canonicalUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  parsed.protocol = "https:";
  parsed.hash = "";
  const kept = new URLSearchParams();
  for (const [key, value] of parsed.searchParams) {
    if (!TRACKING.test(key)) kept.append(key, value);
  }
  parsed.search = "";
  parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
  let path = parsed.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* keep the raw path */
  }
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  parsed.pathname = path;
  void kept;
  return parsed.toString();
}

const WIRE_LISTED_DOMAIN: Record<string, string> = {
  Reuters: "reuters.com",
  "Associated Press": "apnews.com",
};

/** Listed domain for corroboration. Google News wire links stay attributed to the wire. */
export function listedDomain(url: string, outlet?: string): string | null {
  const domain = registrableDomain(url);
  if (domain && ALLOW_DOMAINS.has(domain)) return domain;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    host = "";
  }
  if (host === "news.google.com" && outlet) {
    const mapped = WIRE_LISTED_DOMAIN[outlet];
    if (mapped && ALLOW_DOMAINS.has(mapped)) return mapped;
  }
  return null;
}

export function registrableDomain(urlOrHost: string): string | null {
  let host = urlOrHost;
  if (urlOrHost.includes("://")) {
    const canonical = canonicalUrl(urlOrHost);
    if (!canonical) return null;
    host = new URL(canonical).hostname;
  }
  host = host.toLowerCase().replace(/^www\./, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1] ?? "";
  const second = parts[parts.length - 2] ?? "";
  if (MULTI_TLD.has(last) && SECOND_LEVEL.has(second) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

export const ALLOW_DOMAINS = new Set<string>([
  "bbc.co.uk",
  "bbci.co.uk",
  "aljazeera.com",
  "france24.com",
  "dw.com",
  "theguardian.com",
  "npr.org",
  "japantimes.co.jp",
  "tass.com",
  "aa.com.tr",
  "un.org",
  "iaea.org",
  "mofa.gov.tw",
  "defense.gov",
  "war.gov",
  "state.gov",
  "travel.state.gov",
  "gov.uk",
  "federalregister.gov",
  "usgs.gov",
  "earthquake.usgs.gov",
  "gdacs.org",
  "reuters.com",
  "apnews.com",
  "afp.com",
  "euronews.com",
  "themoscowtimes.com",
  "ukrinform.net",
  "pravda.com.ua",
  "arabnews.com",
  "middleeasteye.net",
  "al-monitor.com",
  "jpost.com",
  "africanews.com",
  "balkaninsight.com",
  "lemonde.fr",
  "cgtn.com",
  "politico.eu",
]);

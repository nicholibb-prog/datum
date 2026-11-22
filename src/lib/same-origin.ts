// /api/summarize spends local model time, so only the desk's own page may call
// it. A request passes when its Origin (or, when there is no usable Origin, its
// Sec-Fetch-Site) shows a same-origin, loopback-only caller.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function parse(origin: string): URL | null {
  try {
    return new URL(origin);
  } catch {
    return null;
  }
}

export function sameOriginRequest(
  headers: Headers,
  port: string,
  /**
   * Item 174: when an auth value is configured, an absent Sec-Fetch-Site is not
   * evidence of a same-origin browser caller -- it is a non-browser request
   * carrying no metadata at all. Require the header in that mode; with no auth
   * value configured the desk is loopback-only and the bare-curl runbook stays.
   */
  requireFetchMetadata = false,
): boolean {
  const origin = headers.get("origin");
  const site = (headers.get("sec-fetch-site") ?? "").toLowerCase();

  if (origin && origin !== "null") {
    const url = parse(origin);
    if (!url) return false;
    if (!LOOPBACK_HOSTS.has(url.hostname)) return false;
    return url.port === port;
  }

  // No usable Origin: fall back to fetch metadata. same-origin and none pass;
  // cross-site and same-site do not. An absent header is a non-browser caller:
  // it passes only while no auth value is configured (item 174).
  if (site === "cross-site" || site === "same-site") return false;
  if (site === "") return !requireFetchMetadata;
  return site === "same-origin" || site === "none";
}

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

export function sameOriginRequest(headers: Headers, port: string): boolean {
  const origin = headers.get("origin");
  const site = (headers.get("sec-fetch-site") ?? "").toLowerCase();

  if (origin && origin !== "null") {
    const url = parse(origin);
    if (!url) return false;
    if (!LOOPBACK_HOSTS.has(url.hostname)) return false;
    return url.port === port;
  }

  // No usable Origin: fall back to fetch metadata. same-origin and none pass;
  // cross-site and same-site do not. An absent header (plain curl) still passes
  // so the loopback runbook keeps working, but it cannot come from a browser
  // page because browsers always send Sec-Fetch-Site on POST.
  if (site === "cross-site" || site === "same-site") return false;
  return site === "same-origin" || site === "none" || site === "";
}

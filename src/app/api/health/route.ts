import { currentDesk, deskState } from "@/lib/desk-store";
import { freshnessShape } from "@/lib/freshness-store";
import { feedPollChanges } from "@/lib/cache";
import { resolveBindHost } from "@/lib/bind-host";
import { requestIsLoopback } from "@/lib/loopback";
import { credentialsAccepted, loadSessionSecret } from "@/lib/session-cookie";

/**
 * Cheap liveness probe (item 181). The supervisor used to probe `/`, which
 * renders the whole page; under a build stall the page took >2 s and the
 * watchdog killed a healthy process 556 times. This route only reads the
 * published in-memory snapshot and never builds, so it answers even while the
 * desk is mid-refresh. It returns 200 whenever the process can answer at all;
 * `warm:false` means the poller has not published yet, which is a startup
 * condition, not a hang.
 *
 * R-05: the probe and the detail are now two different answers.
 *
 *   ?probe=1  or  HEAD   -> 200 `{ok:true}` for anyone. Status only.
 *   no probe param       -> the full body for a token holder or a loopback
 *                           caller; otherwise 200 `{ok:true}`.
 *
 * The route never answers 401: a 401 reads as "down" to the supervisor's
 * `-o /dev/null -w %{http_code}` check, so the gate is on the payload, not the
 * status. See docs/HEALTH.md for the contract.
 */
function detailBody() {
  const snap = currentDesk();
  const state = deskState();
  return {
    ok: true,
    warm: state.warm && snap != null,
    feedsOk: snap ? snap.feeds.filter((feed) => feed.ok).length : 0,
    feedsFailed: snap ? snap.feeds.filter((feed) => !feed.ok).map((feed) => feed.id) : [],
    // Every rail row is also in `depth`, so summing the two lists counted the
    // rail twice. Report the distinct rows the desk holds.
    rows: snap ? new Set([...snap.events, ...snap.depth].map((event) => event.id)).size : 0,
    deskRows: snap ? snap.deskOf.length : 0,
    warmedAt: snap ? snap.generatedAt : null,
    ageMs: snap ? Math.max(0, Date.now() - snap.generatedAt) : null,
    phase: snap ? snap.phase : null,
    stale: snap ? snap.stale : true,
    // geo-p95: the freshness buffer's shape (counts only), so a stalled p95 can
    // be read from the wire: samples held, of those past the 24 h window.
    freshness: freshnessShape(),
    // B12/7: the last poll's added/removed rows per feed (only feeds that moved).
    feedChanges: feedPollChanges(),
  };
}

const PROBE_HEADERS = { "cache-control": "no-store", "x-datum-health": "1" };

function probeResponse(): Response {
  return Response.json({ ok: true }, { headers: PROBE_HEADERS });
}

function wantsProbe(request: Request): boolean {
  const url = new URL(request.url);
  return url.searchParams.has("probe");
}

/** True when the caller may see feed ids and counts. */
function detailAllowed(request: Request): boolean {
  let sessionSecret: string | undefined;
  try {
    sessionSecret = loadSessionSecret();
  } catch {
    sessionSecret = (process.env.SESSION_SECRET ?? "").trim() || undefined;
  }
  const authenticated = credentialsAccepted({
    dashToken: process.env.DASH_TOKEN,
    cookie: request.headers.get("cookie")?.match(/(?:^|;\s*)datum_session=([^;]+)/)?.[1],
    header: request.headers.get("x-datum-token") ?? undefined,
    sessionSecret,
  });
  if (authenticated) return true;
  return requestIsLoopback({
    forwardedFor: request.headers.get("x-forwarded-for"),
    bindHost: resolveBindHost(process.env),
  });
}

export async function GET(request: Request) {
  if (wantsProbe(request)) return probeResponse();
  if (!detailAllowed(request)) return probeResponse();
  return Response.json(detailBody(), { headers: PROBE_HEADERS });
}

/** HEAD is the other token-free probe form; the server drops the body. */
export async function HEAD() {
  return probeResponse();
}

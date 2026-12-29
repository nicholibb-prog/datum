import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GET, HEAD } from "@/app/api/health/route";
import { publishDesk, resetDesk } from "@/lib/desk-store";
import type { Snapshot } from "@/lib/types";

/** A loopback caller with no token, which is the default deployment. */
function probe(path = "/api/health", headers: Record<string, string> = {}): Request {
  return new Request(`http://127.0.0.1:43123${path}`, { headers });
}

function snapshot(now: number): Snapshot {
  return {
    events: [],
    depth: [],
    fetchedAt: now,
    stale: false,
    partial: false,
    revision: "rev",
    feeds: [
      { id: "a", label: "A", ok: true, error: null, fetchedAt: now, count: 1 },
      { id: "b", label: "B", ok: false, error: "timeout", fetchedAt: null, count: 0 },
    ],
    generatedAt: now,
    phase: "settled",
    parsed: 0,
    pending: [],
    synthetic: false,
    deskOf: [],
    ledger: {
      ingested: 0,
      shown: 0,
      duplicates: 0,
      rejected: 0,
      reconciled: true,
      byReason: {},
      byReasonRowsUnlisted: 0,
      records: [],
    },
    okkin: null,
    summaries: {},
  };
}

describe("health probe (item 181)", () => {
  afterEach(() => {
    resetDesk();
  });

  it("answers 200 before the first publish, saying it is not warm", async () => {
    const response = await GET(probe());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; warm: boolean; rows: number };
    expect(body.ok).toBe(true);
    expect(body.warm).toBe(false);
    expect(body.rows).toBe(0);
  });

  it("reports the published desk without building", async () => {
    publishDesk("live:1:1", snapshot(Date.now()));
    const body = (await (await GET(probe())).json()) as {
      ok: boolean;
      warm: boolean;
      feedsOk: number;
      feedsFailed: string[];
      phase: string;
      stale: boolean;
    };
    expect(body.ok).toBe(true);
    expect(body.warm).toBe(true);
    expect(body.feedsOk).toBe(1);
    expect(body.feedsFailed).toEqual(["b"]);
    expect(body.phase).toBe("settled");
    expect(body.stale).toBe(false);
  });

  it("counts a rail row once even though it also sits in the depth list", async () => {
    const snap = snapshot(Date.now());
    const row = { id: "same-row" } as Snapshot["events"][number];
    snap.events = [row];
    snap.depth = [row];
    publishDesk("live:2:2", snap);
    const body = (await (await GET(probe())).json()) as { rows: number };
    expect(body.rows).toBe(1);
  });
});

/**
 * R-05 / G18: the operator needs a token-free probe; the data must not be free.
 * Every case below is a real caller shape, not a synthetic one:
 *   - the supervisor: `curl -o /dev/null -w %{http_code} /api/health?probe=1`
 *   - a browser/monitor on another host against a `BIND_HOST=0.0.0.0` desk
 *   - the local alert script on loopback
 *   - an operator with the token from a remote host
 */
describe("health detail is gated (R-05)", () => {
  const TOKEN = "health-test-token";
  const SECRET = "health-test-secret";
  const env = { dash: process.env.DASH_TOKEN, bind: process.env.BIND_HOST, secret: process.env.SESSION_SECRET };

  beforeEach(() => {
    publishDesk("live:r05:1", snapshot(Date.now()));
  });

  afterEach(() => {
    resetDesk();
    if (env.dash === undefined) delete process.env.DASH_TOKEN;
    else process.env.DASH_TOKEN = env.dash;
    if (env.bind === undefined) delete process.env.BIND_HOST;
    else process.env.BIND_HOST = env.bind;
    if (env.secret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = env.secret;
  });

  const remoteDesk = () => {
    process.env.DASH_TOKEN = TOKEN;
    process.env.SESSION_SECRET = SECRET;
    process.env.BIND_HOST = "0.0.0.0";
  };

  it("probe=1 returns {ok} only, for an unauthenticated remote caller", async () => {
    remoteDesk();
    const response = await GET(probe("/api/health?probe=1", { "x-forwarded-for": "203.0.113.9" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("HEAD is a token-free probe with no detail", async () => {
    remoteDesk();
    const response = await HEAD();
    expect(response.status).toBe(200);
    // The route answers with `{ok:true}`; Node drops the body of a HEAD reply.
    expect(await response.json()).toEqual({ ok: true });
  });

  it("an unauthenticated non-loopback caller gets no feed ids or counts", async () => {
    remoteDesk();
    const response = await GET(probe("/api/health", { "x-forwarded-for": "203.0.113.9" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({ ok: true });
    const text = JSON.stringify(body);
    for (const leak of ["feedsFailed", "feedsOk", "rows", "deskRows", "feedChanges", "freshness"]) {
      expect(text).not.toContain(leak);
    }
  });

  it("refuses the loopback exemption when a proxy forwards a public hop", async () => {
    remoteDesk();
    // A client-supplied 127.0.0.1 first hop must not unlock the detail.
    const response = await GET(probe("/api/health", { "x-forwarded-for": "127.0.0.1, 203.0.113.9" }));
    expect(await response.json()).toEqual({ ok: true });
  });

  it("the token opens the detail from a remote host", async () => {
    remoteDesk();
    const response = await GET(
      probe("/api/health", { "x-datum-token": TOKEN, "x-forwarded-for": "203.0.113.9" }),
    );
    const body = (await response.json()) as { feedsFailed?: string[]; rows?: number };
    expect(body.feedsFailed).toEqual(["b"]);
    expect(body.rows).toBe(0);
  });

  it("a wrong token still gets only the probe body, not a 401", async () => {
    remoteDesk();
    const response = await GET(probe("/api/health", { "x-datum-token": "wrong", "x-forwarded-for": "203.0.113.9" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("a loopback caller gets the detail without a token", async () => {
    remoteDesk();
    process.env.BIND_HOST = "127.0.0.1";
    const response = await GET(probe("/api/health"));
    const body = (await response.json()) as { feedsFailed?: string[] };
    expect(body.feedsFailed).toEqual(["b"]);
  });
});

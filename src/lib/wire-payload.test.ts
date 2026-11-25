import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import type { DropRecord } from "@/lib/drop-log";
import type { Snapshot } from "@/lib/types";
import { jsonResponse, pagePayload, wirePayload } from "@/lib/wire-payload";

const record: DropRecord = {
  detail: "rejected",
  itemId: "row-1",
  reason: "outside_window",
  title: "old",
  url: "https://example.test/old",
  outlet: "Example",
};

function snapshot(): Snapshot {
  return {
    events: [],
    depth: [],
    fetchedAt: 1,
    stale: false,
    partial: false,
    revision: "rev-1",
    feeds: [
      { id: "ok-feed", label: "OK", ok: true, error: null, fetchedAt: 1, count: 2 },
      { id: "dead-feed", label: "Dead", ok: false, error: "timeout", fetchedAt: null, count: 0 },
    ],
    generatedAt: 1,
    phase: "settled",
    parsed: 3,
    pending: [],
    synthetic: false,
    deskOf: [],
    ledger: {
      ingested: 3,
      shown: 2,
      duplicates: 0,
      rejected: 1,
      reconciled: true,
      byReason: { outside_window: 1 },
      byReasonRowsUnlisted: 0,
      records: [record],
    },
    okkin: null,
    summaries: {},
  };
}

describe("events wire payload (items 65/66)", () => {
  it("drops the unused deskOf array and the full ledger record list", () => {
    const payload = wirePayload(snapshot());
    expect("deskOf" in payload).toBe(false);
    expect(payload.ledger?.records).toEqual([]);
    // Totals the dashboard renders stay.
    expect(payload.ledger?.ingested).toBe(3);
    expect(payload.ledger?.byReason).toEqual({ outside_window: 1 });
    expect(payload.revision).toBe("rev-1");
    expect(payload.feeds?.length).toBe(2);
  });

  it("leaves the source snapshot untouched", () => {
    const snap = snapshot();
    wirePayload(snap);
    expect(snap.deskOf).toEqual([]);
    expect(snap.ledger.records).toEqual([record]);
  });

  it("projects the server-rendered page too (items 65/68)", () => {
    const snap = snapshot();
    const heavy = { ...snap, deskOf: [{ ...snap.depth[0]!, id: "desk-row" }] };
    const payload = pagePayload(heavy);
    expect(payload.deskOf).toEqual([]);
    expect(payload.ledger.records).toEqual([]);
    // Everything the dashboard renders survives the projection.
    expect(payload.events).toBe(snap.events);
    expect(payload.depth).toBe(snap.depth);
    expect(payload.ledger.ingested).toBe(3);
    // The source snapshot keeps its rows.
    expect(heavy.deskOf).toHaveLength(1);
  });

  it("gzips the body when the client accepts gzip", async () => {
    const request = new Request("http://127.0.0.1/api/events", {
      headers: { "accept-encoding": "gzip, deflate, br" },
    });
    const response = await jsonResponse(request, { hello: "world" });
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toBe("accept-encoding");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(JSON.parse(gunzipSync(bytes).toString("utf8"))).toEqual({ hello: "world" });
  });

  it("sends plain JSON when gzip is not accepted", async () => {
    const response = await jsonResponse(new Request("http://127.0.0.1/api/events"), { hello: "world" });
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.json()).toEqual({ hello: "world" });
  });
});

describe("summaries off the wire (B5/83)", () => {
  it("drops the summaries map but keeps each event's own summary", () => {
    const snap = snapshot();
    snap.summaries = { "row-1": "one line" };
    const payload = wirePayload(snap);
    expect("summaries" in payload).toBe(false);
    // The server snapshot keeps it (the events carry their own copy too).
    expect(snap.summaries).toEqual({ "row-1": "one line" });
  });
});

describe("request id header (B5/80)", () => {
  it("stamps an id on every response and echoes the caller's", async () => {
    const plain = await jsonResponse(new Request("http://127.0.0.1/api/events"), { hello: 1 });
    expect(plain.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const echoed = await jsonResponse(
      new Request("http://127.0.0.1/api/events", { headers: { "x-request-id": "abc123" } }),
      { hello: 1 },
    );
    expect(echoed.headers.get("x-request-id")).toBe("abc123");
    const zipped = await jsonResponse(
      new Request("http://127.0.0.1/api/events", { headers: { "accept-encoding": "gzip" } }),
      { hello: 1 },
    );
    expect(zipped.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("ETag / 304 on the poll route (item 69)", () => {
  it("returns the revision as a strong ETag", async () => {
    const response = await jsonResponse(new Request("http://127.0.0.1/api/events"), { hello: "world" }, "rev-9");
    expect(response.headers.get("etag")).toBe('"rev-9"');
  });

  it("answers 304 with no body when the client already has that revision", async () => {
    const request = new Request("http://127.0.0.1/api/events", { headers: { "if-none-match": '"rev-9"' } });
    const response = await jsonResponse(request, { hello: "world" }, "rev-9");
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
    expect(response.headers.get("etag")).toBe('"rev-9"');
  });

  it("accepts a weak tag and a list, and misses a different revision", async () => {
    const weak = new Request("http://127.0.0.1/api/events", { headers: { "if-none-match": 'W/"rev-8", "rev-9"' } });
    expect((await jsonResponse(weak, {}, "rev-9")).status).toBe(304);
    const other = new Request("http://127.0.0.1/api/events", { headers: { "if-none-match": '"rev-8"' } });
    expect((await jsonResponse(other, {}, "rev-9")).status).toBe(200);
  });

  it("ignores the tag when the caller has none", async () => {
    const response = await jsonResponse(new Request("http://127.0.0.1/api/events"), { hello: "world" });
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
  });
});

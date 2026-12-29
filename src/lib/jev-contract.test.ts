/**
 * What the Jev Command Center reads from Datum, field by field (its files
 * src/datum-view.mjs and probeDatumHealth in src/server.mjs). It runs on the
 * same computer, sends no token and asks http://127.0.0.1:43123. A field that is
 * renamed here goes blank there without an error, so this test names them all.
 */
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GET as events } from "@/app/api/events/route";
import { GET as freshness } from "@/app/api/freshness/route";
import { GET as health } from "@/app/api/health/route";
import { GET as status } from "@/app/api/status/route";
import { POST as summarize } from "@/app/api/summarize/route";
import { GET as triage } from "@/app/api/triage/status/route";
import { warmDesk } from "@/lib/cache";
import { currentDesk } from "@/lib/desk-store";
import { securityHeaders } from "@/lib/security-headers";

const ORIGIN = "http://127.0.0.1:43123";
type Json = Record<string, unknown>;
const HEADERS = { accept: "application/json", "accept-encoding": "identity" };
async function read(route: (request: Request) => Promise<Response>, path: string): Promise<Json> {
  const response = await route(new Request(`${ORIGIN}${path}`, { headers: HEADERS }));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-encoding")).toBeNull();
  return (await response.json()) as Json;
}

beforeAll(async () => {
  vi.stubEnv("DATUM_SEED", "1");
  vi.stubEnv("BIND_HOST", "127.0.0.1");
  vi.stubEnv("DASH_TOKEN", "");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  warmDesk("boot");
  await vi.waitFor(() => expect(currentDesk()).toBeTruthy(), { timeout: 10_000 });
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the Jev Command Center finds what it reads", () => {
  it("/api/events: the desk and every field of a story", async () => {
    const body = await read(events, "/api/events");
    expect(["fetching", "settled"]).toContain(body.phase);
    expect(typeof body.stale).toBe("boolean");
    expect((body.feeds as Json[]).every((feed) => typeof feed.ok === "boolean" && typeof feed.label === "string" && typeof feed.id === "string")).toBe(true);
    const stories = [...(body.events as Json[]), ...(body.depth as Json[])];
    expect(stories.length).toBeGreaterThan(3);
    for (const story of stories) {
      for (const key of ["id", "title", "outlet", "url", "seenAt", "category"]) expect(typeof story[key], key).toBe("string");
      expect(typeof story.mustSee).toBe("boolean");
      expect(["political", "physical"]).toContain(story.layer);
      expect(["multi", "single"]).toContain(story.corroboration);
      expect(Array.isArray(story.mentionedIso3)).toBe(true);
      for (const key of ["lat", "lon", "countryIso3", "locationName"]) expect(story, key).toHaveProperty(key);
    }
  });

  it("/api/freshness, /api/health and /api/triage/status", async () => {
    const lag = await read(freshness as never, "/api/freshness");
    for (const span of ["last30m", "last24h"]) for (const key of ["medianMs", "p95Ms"]) expect(lag[span]).toHaveProperty(key);
    expect(typeof lag.goalMet).toBe("boolean");

    const state = await read(health, "/api/health");
    expect(Array.isArray(state.feedsFailed)).toBe(true);
    expect(state).toMatchObject({ warm: true, stale: expect.any(Boolean), phase: expect.any(String), ageMs: expect.any(Number) });

    const sorting = await read(triage as never, "/api/triage/status");
    expect(sorting).toMatchObject({ paused: false, error: null, classified: expect.any(Number), unclassified: expect.any(Number) });
  });

  it("/api/summarize: a title in, a text out", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ response: "Talks in Ankara." }));
    const response = await summarize(
      new Request(`${ORIGIN}/api/summarize`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json", origin: ORIGIN, host: "127.0.0.1:43123" },
        body: JSON.stringify({ title: "Turkey and NATO hold Black Sea military talks" }),
      }),
    );
    vi.unstubAllGlobals();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: "Talks in Ankara." });
  });

  it("/api/status: one light, one sentence, one line per part", async () => {
    const body = await read(status as never, "/api/status");
    expect(body).toMatchObject({ app: "datum", status: "green", reason: "Datum is showing sample headlines." });
    expect(Date.parse(String(body.checkedAt))).not.toBeNaN();
    expect(body.checks).toEqual([
      { id: "desk", status: "green", message: expect.any(String) },
      { id: "sources", status: "green", message: expect.any(String) },
      { id: "sorting", status: "green", message: expect.any(String) },
    ]);
  });

  it("the front page may not be framed, which Jev reads as: open it in its own tab", () => {
    const names = securityHeaders(false).map((header) => header.key.toLowerCase());
    expect(names).toContain("x-frame-options");
    expect(readFileSync(new URL("./csp.ts", import.meta.url), "utf8")).toContain("frame-ancestors 'none'");
  });
});

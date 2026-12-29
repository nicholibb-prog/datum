import { describe, expect, it } from "vitest";

import { GET } from "@/app/api/triage/status/route";

describe("GET /api/triage/status", () => {
  it("answers JSON from memory, with a lane shape even before the first pass", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(typeof body.warm).toBe("boolean");
    expect(typeof body.paused).toBe("boolean");
    // The fields the operator watches for a stalled lane.
    for (const key of ["model", "error", "classified", "unclassified", "updatedAt", "rows"]) {
      expect(key in body).toBe(true);
    }
    // The lane's live last-pass record is part of the scheduler block, so a
    // just-restarted process does not read as a stalled lane.
    const scheduler = body.scheduler as Record<string, unknown>;
    expect("lastPass" in scheduler).toBe(true);
    expect([null, "batch", "interval", "recovered"]).toContain(scheduler.due);
  });
});

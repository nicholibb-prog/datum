import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/health/route";
import { resetDesk } from "@/lib/desk-store";

const doc = readFileSync(new URL("../../docs/HEALTH.md", import.meta.url), "utf8");

/** A loopback caller with no token: the default deployment sees full detail. */
function probe(path = "/api/health"): Request {
  return new Request(`http://127.0.0.1:43123${path}`);
}

function declaredFields(): string[] {
  const match = /<!-- health-fields: ([^>]+?) -->/.exec(doc);
  expect(match, "docs/HEALTH.md must carry a `<!-- health-fields: ... -->` comment").not.toBeNull();
  return match![1]!.trim().split(/\s+/);
}

afterEach(() => {
  resetDesk();
});

/**
 * G19: the health contract is documented or it is not a contract. This test
 * fails when a field is added, removed, or renamed in the detail body without
 * the same change in docs/HEALTH.md (and vice versa).
 */
describe("/api/health contract (docs/HEALTH.md)", () => {
  it("documents exactly the detail fields the route returns, in order", async () => {
    const body = (await (await GET(probe())).json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(declaredFields());
  });

  it("has a table row for every documented field", () => {
    for (const field of declaredFields()) {
      expect(doc, `docs/HEALTH.md has no table row for \`${field}\``).toContain(`| \`${field}\` |`);
    }
  });

  it("documents the token-free probe, the 200 and the 503 meaning", () => {
    expect(doc).toContain("| `200` |");
    expect(doc).toContain("| `503` |");
    expect(doc).toContain("warm:false");
    expect(doc).toContain("?probe=1");
  });

  it("answers 200 with a JSON object and the no-store header", async () => {
    const response = await GET(probe());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-datum-health")).toBe("1");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
  });

  it("keeps the token-free probe body to ok only", async () => {
    const body = (await (await GET(probe("/api/health?probe=1"))).json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["ok"]);
  });
});

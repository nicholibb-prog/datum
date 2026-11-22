import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { POST } from "@/app/api/session/route";

const TOKEN = "test-only-dash-token";
const ORIGIN = "http://127.0.0.1:43123";

function unlock(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/api/session`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const previousToken = process.env.DASH_TOKEN;
const previousSecret = process.env.SESSION_SECRET;

beforeEach(() => {
  process.env.DASH_TOKEN = TOKEN;
  // Keep the test off the real key file: loadSessionSecret() would otherwise
  // migrate the live key into ~/.local/state.
  process.env.SESSION_SECRET = "test-only-session-secret";
});

afterEach(() => {
  if (previousToken === undefined) delete process.env.DASH_TOKEN;
  else process.env.DASH_TOKEN = previousToken;
  if (previousSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = previousSecret;
});

describe("POST /api/session (item 180/169/173)", () => {
  it("answers a cross-origin POST with the same 401 body as a wrong token", async () => {
    const cross = await POST(unlock({ token: TOKEN }, { origin: "http://evil.example:43123", "x-forwarded-for": "10.0.0.1" }));
    const wrong = await POST(unlock({ token: "nope" }, { "x-forwarded-for": "10.0.0.2" }));
    expect(cross.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await cross.json()).toEqual(await wrong.json());
    // A rejected origin never mints a cookie.
    expect(cross.headers.get("set-cookie")).toBeNull();
  });

  it("answers the sixth wrong token in a minute with 429 and retry-after", async () => {
    const ip = { "x-forwarded-for": "10.0.0.3" };
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push((await POST(unlock({ token: "wrong" }, ip))).status);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    const blocked = await POST(unlock({ token: "wrong" }, ip));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
  });

  it("mints a Secure cookie behind TLS and binds it to the token", async () => {
    const response = await POST(
      unlock({ token: TOKEN }, { "x-forwarded-for": "10.0.0.4", "x-forwarded-proto": "https", host: "desk.example" }),
    );
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("datum_session=");
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    // The cookie must not be the token itself.
    expect(cookie.includes(TOKEN)).toBe(false);
  });

  it("keeps answering the local mode when no token is configured", async () => {
    delete process.env.DASH_TOKEN;
    const response = await POST(unlock({}, { "x-forwarded-for": "10.0.0.5" }));
    expect(await response.json()).toEqual({ ok: true, mode: "local" });
  });
});

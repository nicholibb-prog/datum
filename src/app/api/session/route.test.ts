import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";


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

/** Each test gets a fresh module: the attempt counter is shared by all callers. */
let POST: (typeof import("@/app/api/session/route"))["POST"];

beforeEach(async () => {
  vi.resetModules();
  ({ POST } = await import("@/app/api/session/route"));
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

  it("mints a cookie for the desk's own page on a non-loopback bind", async () => {
    // README: a non-loopback BIND_HOST is allowed once DASH_TOKEN is set, so the
    // operator unlocks from that host too. The origin is not a loopback literal
    // there; it is whatever host the browser typed, which is this request's Host.
    const host = "10.0.0.5:43123";
    const same = new Request(`http://${host}/api/session`, {
      method: "POST",
      headers: { host, origin: `http://${host}`, "content-type": "application/json", "x-forwarded-for": "10.0.0.6" },
      body: JSON.stringify({ token: TOKEN }),
    });
    const response = await POST(same);
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie") ?? "").toContain("datum_session=");

    // A page on another host is still refused, with the same 401 body.
    const cross = await POST(
      new Request(`http://${host}/api/session`, {
        method: "POST",
        headers: { host, origin: "http://evil.example", "content-type": "application/json", "x-forwarded-for": "10.0.0.7" },
        body: JSON.stringify({ token: TOKEN }),
      }),
    );
    expect(cross.status).toBe(401);
    expect(cross.headers.get("set-cookie")).toBeNull();
  });

  it("answers a token that is not a string with 401, not a crash", async () => {
    for (const token of [12345, null, { value: TOKEN }, [TOKEN], true]) {
      const response = await POST(unlock({ token }, { "x-forwarded-for": "10.0.1.1" }));
      expect(response.status, JSON.stringify(token)).toBe(401);
      expect(await response.json()).toEqual({ error: "The token did not match." });
    }
  });

  it("accepts the configured token with surrounding whitespace", async () => {
    // The configured value is trimmed, so whitespace can never be part of a
    // valid token; a paste that carries a trailing newline must still unlock.
    const response = await POST(unlock({ token: `  ${TOKEN}\n` }, { "x-forwarded-for": "10.0.1.2" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie") ?? "").toContain("datum_session=");
  });

  it("cannot be dodged by sending a new address with every attempt", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await POST(
        unlock({ token: "wrong" }, { "x-forwarded-for": `10.9.0.${attempt}`, "x-real-ip": `10.8.0.${attempt}`, forwarded: `for=10.7.0.${attempt}` }),
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
    // Not even the right token gets through while it is closed.
    expect((await POST(unlock({ token: TOKEN }))).status).toBe(429);
  });

  it("starts counting afresh after a correct token", async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) await POST(unlock({ token: "wrong" }));
    expect((await POST(unlock({ token: TOKEN }))).status).toBe(200);
    expect((await POST(unlock({ token: "wrong" }))).status).toBe(401);
  });
});

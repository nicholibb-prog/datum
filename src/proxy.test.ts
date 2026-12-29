import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { signSession } from "@/lib/session-cookie";
import { proxy } from "@/proxy";

/**
 * G02 gap 2: `src/proxy.ts` is the auth gate. `csp.ts` and `session-cookie.ts`
 * are unit-tested; the wiring that actually answers 401 / redirects to
 * /unlock was never loaded. A regression here is an open desk.
 *
 * SPEC.md:53 -- `DASH_TOKEN`, when set, is required as an httpOnly cookie or
 * `x-datum-token`. Unset means local open access.
 */
const TOKEN = "unit-test-dash-token";
const SECRET = "unit-test-session-secret";

function request(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(`http://127.0.0.1:43123${path}`), { headers });
}

function nextApplied(response: Response, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name}`);
}

function overridden(response: Response): string[] {
  return (response.headers.get("x-middleware-override-headers") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
}

const previous = {
  dash: process.env.DASH_TOKEN,
  secret: process.env.SESSION_SECRET,
};

beforeEach(() => {
  process.env.DASH_TOKEN = TOKEN;
  process.env.SESSION_SECRET = SECRET;
});

afterEach(() => {
  if (previous.dash === undefined) delete process.env.DASH_TOKEN;
  else process.env.DASH_TOKEN = previous.dash;
  if (previous.secret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = previous.secret;
});

describe("proxy auth gate (SPEC.md:53)", () => {
  it("answers 401 JSON for an /api path with no token and no cookie", () => {
    const response = proxy(request("/api/events"));
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it("answers 401 for a wrong header token, including a different-length one", () => {
    for (const bad of ["wrong", `${TOKEN}x`, TOKEN.slice(0, -1)]) {
      const response = proxy(request("/api/events", { "x-datum-token": bad }));
      expect(response.status).toBe(401);
    }
  });

  it("lets the exact header token through and puts the CSP nonce on the request", () => {
    const response = proxy(request("/api/events", { "x-datum-token": TOKEN }));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    const names = overridden(response);
    expect(names).toContain("content-security-policy");
    expect(names).toContain("x-nonce");
    const nonce = nextApplied(response, "x-nonce");
    expect(nonce).toBeTruthy();
    // The request header Next reads and the response header the browser
    // enforces must carry the same nonce (csp.ts item 172).
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`'nonce-${nonce}'`);
    expect(nextApplied(response, "content-security-policy")).toBe(csp);
  });

  it("accepts a valid session cookie without the header", () => {
    const cookie = signSession(SECRET, Date.now(), 60_000, TOKEN);
    const response = proxy(request("/api/events", { cookie: `datum_session=${cookie}` }));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("rejects a forged or expired session cookie", () => {
    const forged = signSession(SECRET, Date.now(), 60_000, "a-different-token");
    expect(proxy(request("/api/events", { cookie: `datum_session=${forged}` })).status).toBe(401);

    const expired = signSession(SECRET, Date.now() - 120_000, 60_000, TOKEN);
    expect(proxy(request("/api/events", { cookie: `datum_session=${expired}` })).status).toBe(401);

    expect(proxy(request("/api/events", { cookie: "datum_session=not.a.session" })).status).toBe(401);
  });

  it("redirects a page request to /unlock instead of answering JSON", () => {
    const response = proxy(request("/"));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "", "http://127.0.0.1").pathname).toBe("/unlock");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it("keeps the unlock page, session route, and loopback health probe open", () => {
    for (const path of ["/unlock", "/api/session", "/api/health"]) {
      const response = proxy(request(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("x-middleware-next"), path).toBe("1");
    }
  });

  it("is open access when DASH_TOKEN is unset", () => {
    delete process.env.DASH_TOKEN;
    for (const path of ["/", "/api/events"]) {
      const response = proxy(request(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("x-middleware-next"), path).toBe("1");
    }
  });
});

/**
 * G17 token matrix, round 2: five attack shapes that a naive `===` or a
 * fall-through to the cookie would let through. Every one must fail closed.
 */
describe("token gate fails closed (G17)", () => {
  const cookie = () => signSession(SECRET, Date.now(), 60_000, TOKEN);

  it("rejects an empty x-datum-token header", () => {
    expect(proxy(request("/api/events", { "x-datum-token": "" })).status).toBe(401);
  });

  it("rejects whitespace and padded tokens (no trimming into a match)", () => {
    // Leading/trailing SP and HT are stripped by the Headers parser itself, so
    // the only whitespace an attacker can actually deliver is interior or
    // non-ASCII. Both must fail.
    for (const bad of [" ", "   ", `${TOKEN} ${TOKEN}`, `${TOKEN}\t${TOKEN}`, `${TOKEN}\u00a0`, `\u00a0${TOKEN}`]) {
      expect(proxy(request("/api/events", { "x-datum-token": bad })).status, JSON.stringify(bad)).toBe(401);
    }
  });

  it("rejects a case-varied auth scheme (Bearer/bearer/token:)", () => {
    for (const bad of [`Bearer ${TOKEN}`, `bearer ${TOKEN}`, `BEARER ${TOKEN}`, `Token ${TOKEN}`, `token=${TOKEN}`]) {
      expect(proxy(request("/api/events", { "x-datum-token": bad })).status, bad).toBe(401);
    }
  });

  it("rejects duplicate headers when one of them is wrong", () => {
    const duplicated = new NextRequest(new URL("http://127.0.0.1:43123/api/events"), {
      headers: [
        ["x-datum-token", TOKEN],
        ["x-datum-token", "wrong"],
      ],
    });
    // The fetch Headers object joins duplicates with ", ", so the joined value
    // never equals the token; this pins that behaviour rather than trusting it.
    expect(duplicated.headers.get("x-datum-token")).toContain(",");
    expect(proxy(duplicated).status).toBe(401);
  });

  it("rejects a valid cookie presented alongside a wrong header", () => {
    const response = proxy(
      request("/api/events", { cookie: `datum_session=${cookie()}`, "x-datum-token": "wrong" }),
    );
    expect(response.status).toBe(401);
  });

  it("rejects a wrong cookie presented alongside the right header", () => {
    const forged = signSession(SECRET, Date.now(), 60_000, "other-token");
    const response = proxy(
      request("/api/events", { cookie: `datum_session=${forged}`, "x-datum-token": TOKEN }),
    );
    expect(response.status).toBe(401);
  });
});

/**
 * G17: the policy must be *enforced* on every page, not report-only, and it
 * must carry a fresh nonce in production. `/` and `/unlock` are the two pages
 * the live matrix probes; both are asserted here without a server.
 */
describe("CSP is enforced on every page (G17)", () => {
  beforeEach(() => {
    // `process.env.NODE_ENV` is read-only in @types/node; stubEnv is typed.
    vi.stubEnv("NODE_ENV", "production");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function scriptSources(policy: string): string[] {
    const directive = policy
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("script-src"));
    return (directive ?? "").split(/\s+/).slice(1);
  }

  for (const [path, headers] of [
    ["/", { "x-datum-token": TOKEN }],
    ["/unlock", {}],
  ] as const) {
    it(`sends an enforcing nonce policy on ${path}`, () => {
      const response = proxy(request(path, headers));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-security-policy-report-only")).toBeNull();
      const policy = response.headers.get("content-security-policy") ?? "";
      expect(policy, path).toContain("default-src 'self'");

      const nonce = nextApplied(response, "x-nonce");
      expect(nonce, path).toBeTruthy();
      expect(policy, path).toContain(`'nonce-${nonce}'`);

      const sources = scriptSources(policy);
      expect(sources, path).toContain("'strict-dynamic'");
      expect(sources, path).not.toContain("'unsafe-inline'");
      expect(sources, path).not.toContain("'unsafe-eval'");
      expect(policy, path).toContain("frame-ancestors 'none'");
    });
  }

  it("uses a different nonce per request", () => {
    const a = nextApplied(proxy(request("/unlock")), "x-nonce");
    const b = nextApplied(proxy(request("/unlock")), "x-nonce");
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });
});

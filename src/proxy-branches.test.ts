import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { proxy } from "@/proxy";

/**
 * T04 (mutation gap): `proxy.test.ts` proves the 401 and the redirect happen.
 * It never asserts *where* the redirect points, never reads the 401 body, and
 * never drives the production CSP branch or the `loadSessionSecret()` throw
 * path, so 13 mutants survived and 7 lines were never executed.
 */
const TOKEN = "t04-dash-token";
const SECRET = "t04-session-secret";

function request(path: string): NextRequest {
  return new NextRequest(new URL(`http://127.0.0.1:43123${path}`));
}

const previous = {
  dash: process.env.DASH_TOKEN,
  secret: process.env.SESSION_SECRET,
  nodeEnv: process.env.NODE_ENV,
  secretFile: process.env.DATUM_SESSION_SECRET_FILE,
};

beforeEach(() => {
  process.env.DASH_TOKEN = TOKEN;
  process.env.SESSION_SECRET = SECRET;
});

afterEach(() => {
  process.env.DASH_TOKEN = previous.dash;
  process.env.SESSION_SECRET = previous.secret;
  // `NODE_ENV` is typed readonly; the test restores it through a writable view.
  (process.env as Record<string, string | undefined>).NODE_ENV = previous.nodeEnv;
  process.env.DATUM_SESSION_SECRET_FILE = previous.secretFile;
});

describe("the locked answer says what it is", () => {
  it("returns a 401 whose body names the lock", async () => {
    const response = proxy(request("/api/events"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "locked" });
  });

  it("redirects a page request to /unlock, not to the current path", () => {
    const response = proxy(request("/desk"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/unlock");
  });
});

describe("the CSP the proxy stamps", () => {
  it("ships the strict policy in production and the overlay policy in dev", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const prod = proxy(request("/api/health?probe=1"));
    const prodPolicy = prod.headers.get("content-security-policy") ?? "";
    expect(prodPolicy).toContain("'strict-dynamic'");
    expect(prodPolicy).not.toContain("'unsafe-eval'");

    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    const dev = proxy(request("/api/health?probe=1"));
    const devPolicy = dev.headers.get("content-security-policy") ?? "";
    expect(devPolicy).toContain("'unsafe-eval'");
  });
});

describe("the session secret fallback", () => {
  it("uses SESSION_SECRET when the secret file cannot be read", () => {
    // A path that cannot exist makes loadSessionSecret() throw, which is the
    // branch that falls back to the environment variable.
    process.env.DATUM_SESSION_SECRET_FILE = "/nonexistent/t04/secret";
    process.env.DASH_TOKEN = "";
    const response = proxy(request("/api/events"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBeTruthy();
  });
});

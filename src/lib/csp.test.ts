import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildCsp, createNonce } from "@/lib/csp";

/** The exact pattern Next uses to pick the nonce out of the CSP header. */
const NEXT_NONCE = /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/;

function scriptSources(policy: string): string[] {
  const directive = policy.split(";").map((part) => part.trim()).find((part) => part.startsWith("script-src"));
  return (directive ?? "").split(/\s+/).slice(1);
}

describe("CSP nonce (item 172)", () => {
  it("emits a nonce Next's own parser accepts", () => {
    for (let i = 0; i < 20; i += 1) {
      const nonce = createNonce();
      expect(nonce).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      const quoted = `'nonce-${nonce}'`;
      expect(quoted.match(NEXT_NONCE)?.[1]).toBe(nonce);
    }
  });

  it("never repeats a nonce", () => {
    const seen = new Set(Array.from({ length: 50 }, () => createNonce()));
    expect(seen.size).toBe(50);
  });

  it("production scripts: nonce + strict-dynamic, no unsafe-inline, no unsafe-eval", () => {
    const sources = scriptSources(buildCsp("abc123", false));
    expect(sources).toContain("'nonce-abc123'");
    expect(sources).toContain("'strict-dynamic'");
    expect(sources).not.toContain("'unsafe-inline'");
    expect(sources).not.toContain("'unsafe-eval'");
  });

  it("dev keeps eval and inline for the overlay, and still carries the nonce", () => {
    const sources = scriptSources(buildCsp("abc123", true));
    expect(sources).toContain("'unsafe-eval'");
    expect(sources).toContain("'unsafe-inline'");
    expect(sources).toContain("'nonce-abc123'");
  });

  it("is the policy the request proxy sends", () => {
    const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
    expect(proxy).toContain("buildCsp");
    expect(proxy).toContain('response.headers.set("content-security-policy", policy)');
  });

  it("keeps the rest of the policy", () => {
    const policy = buildCsp("n", false);
    for (const directive of [
      "default-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(policy).toContain(directive);
    }
  });
});

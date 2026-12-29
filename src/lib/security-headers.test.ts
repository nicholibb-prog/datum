import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { securityHeaders } from "@/lib/security-headers";

function map(isDev = false): Record<string, string> {
  return Object.fromEntries(securityHeaders(isDev).map(({ key, value }) => [key.toLowerCase(), value]));
}

/**
 * G17 / D6: the headers the live security matrix asserts, but pinned in a unit
 * test so a future `next.config.ts` edit cannot silently drop one. The values
 * are the boundary, not just the presence: `strict-origin-when-cross-origin`
 * used to leak the desk URL to any outbound link.
 */
describe("security headers (G17)", () => {
  it("refuses framing in production", () => {
    expect(map()["x-frame-options"]).toBe("DENY");
  });

  it("never sends a Referer", () => {
    expect(map()["referrer-policy"]).toBe("no-referrer");
  });

  it("sniffs nothing", () => {
    expect(map()["x-content-type-options"]).toBe("nosniff");
  });

  it("keeps Permissions-Policy minimal: no device API is granted", () => {
    const policy = map()["permissions-policy"] ?? "";
    for (const feature of ["camera", "microphone", "geolocation", "payment", "usb", "display-capture"]) {
      expect(policy, feature).toContain(`${feature}=()`);
    }
    // No feature may be granted to an origin or to `self`.
    expect(policy).not.toMatch(/=(self|\*|")/);
  });

  it("has no duplicate header names", () => {
    const keys = securityHeaders(false).map(({ key }) => key.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("dev keeps everything except X-Frame-Options (Cursor preview iframe)", () => {
    const dev = map(true);
    expect(dev["x-frame-options"]).toBeUndefined();
    expect(dev["referrer-policy"]).toBe("no-referrer");
    expect(dev["x-content-type-options"]).toBe("nosniff");
  });

  it("next.config.ts uses this list, hides the version, and sets no second CSP", () => {
    const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
    expect(config).toContain("securityHeaders(isDev)");
    expect(config).toContain("poweredByHeader: false");
    // A second CSP would intersect with the nonce policy from proxy.ts and
    // drop `'nonce-...'`, so it must not exist here.
    expect(config).not.toContain("Content-Security-Policy");
    expect(config).not.toContain("x-powered-by");
  });
});

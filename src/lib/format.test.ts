import { describe, expect, it } from "vitest";

import { formatStamp, viewerZone } from "@/lib/format";

/**
 * SPEC.md:12 -- "Times show UTC and the viewer's zone, each labeled."
 * `format.ts` was never loaded by any test (G02 gap 5), so every clock and
 * card stamp on the rail was unverified.
 */
describe("formatStamp (SPEC.md:12)", () => {
  it("labels the UTC leg and keeps the instant exact", () => {
    const stamp = formatStamp("2026-11-26T20:00:00Z", "America/Denver");
    expect(stamp.utc).toContain("20:00");
    expect(stamp.utc.endsWith("UTC")).toBe(true);
    // 2026-11-26 is standard time in Denver (UTC-7).
    expect(stamp.local).toContain("13:00");
    // The local leg carries its own zone label, not just a bare time.
    expect(stamp.local).toMatch(/MST|GMT-7/);
  });

  it("applies daylight saving to the local leg", () => {
    const stamp = formatStamp("2026-07-15T20:00:00Z", "America/Denver");
    expect(stamp.utc).toContain("20:00");
    expect(stamp.local).toContain("14:00");
  });

  it("returns a labelled unknown instead of inventing a time", () => {
    expect(formatStamp("nope", "UTC")).toEqual({ utc: "Time unknown", local: "" });
    expect(formatStamp("", "America/Denver")).toEqual({ utc: "Time unknown", local: "" });
  });

  it("does not throw on a zone the runtime rejects; the UTC leg stays correct", () => {
    const stamp = formatStamp("2026-11-26T20:00:00Z", "Not/AZone");
    expect(stamp.utc).toContain("20:00");
    expect(stamp.utc.endsWith("UTC")).toBe(true);
    expect(stamp.local).toBe("");
  });

  it("viewerZone is always a usable IANA name", () => {
    const zone = viewerZone();
    expect(typeof zone).toBe("string");
    expect(zone.length).toBeGreaterThan(0);
    // Whatever the host reports must be accepted by the formatter.
    expect(() => new Intl.DateTimeFormat("en-GB", { timeZone: zone })).not.toThrow();
  });
});

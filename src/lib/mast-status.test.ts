import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { clockLine, countsLine, healthStatus } from "@/lib/mast-status";
import { offlineAnnouncement, offlineCountdown } from "@/lib/offline";

describe("clockLine", () => {
  it("shows UTC and the viewer's zone, each labelled", () => {
    const line = clockLine(new Date("2026-11-26T14:32:07Z"), "America/Denver");
    expect(line).toBe("14:32:07 UTC · 07:32:07 GMT-7");
  });

  it("keeps one labelled UTC reading when the viewer is already on UTC", () => {
    const line = clockLine(new Date("2026-11-26T14:32:07Z"), "UTC");
    expect(line).toBe("14:32:07 UTC");
  });

  it("falls back to UTC instead of throwing on a zone the runtime rejects", () => {
    const line = clockLine(new Date("2026-11-26T00:00:00Z"), "Bad/Zone");
    expect(line).toBe("00:00:00 UTC");
  });

  it("rolls over at midnight in both zones", () => {
    // 06:59:59Z is 23:59:59 in Denver; one second later the day changes.
    expect(clockLine(new Date("2026-11-27T06:59:59Z"), "America/Denver")).toBe("06:59:59 UTC · 23:59:59 GMT-7");
    expect(clockLine(new Date("2026-11-27T07:00:00Z"), "America/Denver")).toBe("07:00:00 UTC · 00:00:00 GMT-7");
  });
});

describe("countsLine", () => {
  it("says one country, not one countries", () => {
    expect(countsLine({ political: 1, mustSee: 0, countries: 1 }, "26 Nov, 14:32 UTC")).toBe(
      "1 political · 0 must see · 1 country named · updated 26 Nov, 14:32 UTC",
    );
  });

  it("pluralises above one and at zero", () => {
    expect(countsLine({ political: 12, mustSee: 2, countries: 7 }, "Not yet")).toBe(
      "12 political · 2 must see · 7 countries named · updated Not yet",
    );
    expect(countsLine({ political: 0, mustSee: 0, countries: 0 }, "Not yet")).toContain("0 countries named");
  });
});

describe("healthStatus", () => {
  const failed = [{ label: "Reuters world", error: "403" }];

  it("stays quiet while the poll is routine", () => {
    expect(healthStatus({ offline: false, phase: "fetching", pending: ["Reuters world"], failed: [] })).toEqual({
      text: "Fetching Reuters world.",
      live: false,
    });
    expect(healthStatus({ offline: false, phase: "settled", pending: [], failed: [] })).toEqual({
      text: "Listed sources answered.",
      live: false,
    });
  });

  it("announces a failed source once", () => {
    const status = healthStatus({ offline: false, phase: "settled", pending: [], failed });
    expect(status.live).toBe(true);
    expect(status.text).toContain("Reuters world");
  });

  it("never claims the sources answered while the tab cannot reach its own API", () => {
    const status = healthStatus({ offline: true, phase: "settled", pending: [], failed: [] });
    expect(status.text).not.toContain("answered");
    expect(status.text).toContain("cannot reach its own API");
    // The offline notice is the one alert; this line must not double-announce it.
    expect(status.live).toBe(false);
  });
});

/** Narrow-layout CSS regression: the masthead is a column there, so it must
 * align to the left edge like the rest of the status block. */
function mediaBlocks(css: string, condition: string): string[] {
  const lines = css.split("\n");
  const blocks: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]?.trim() !== `@media (${condition}) {`) continue;
    const body: string[] = [];
    for (let inner = index + 1; inner < lines.length && lines[inner] !== "}"; inner += 1) body.push(lines[inner]!);
    blocks.push(body.join("\n"));
  }
  return blocks;
}

describe("globals.css masthead at 360px", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

  it("left-aligns the stacked masthead instead of the desktop flex-end", () => {
    const blocks = mediaBlocks(css, "max-width: 900px").filter((block) => /\.mast[^{]*\{/.test(block));
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.some((block) => /\.mast[^{]*\{[^}]*align-items:\s*flex-start/.test(block))).toBe(true);
  });

  it("gives the offline retry a 44 px target and a visible focus ring", () => {
    const rule = css.match(/\.status-offline \.retry \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("min-height: 2.75rem");
    expect(css).toContain(".status-offline .retry:focus-visible");
  });
});

/** The offline notice ticks every second, so only a sentence that does not tick
 * may carry the alert. W01 (aria-hidden countdown + sr-only sentence) and W12
 * (role="alert" on offlineAnnouncement, countdown beside it) fixed the same
 * re-announcement bug; the merged notice keeps one live region — W12's — so
 * these cases assert that contract rather than W01's exact markup. */
describe("OfflineNotice announcements", () => {
  const source = readFileSync(new URL("../components/dashboard.tsx", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("function OfflineNotice"), source.indexOf("function DeskState"));
  const lines = body.split("\n");
  const alertLine = lines.find((line) => line.includes('role="alert"')) ?? "";
  const countdownLine = lines.find((line) => line.includes("offlineCountdown(")) ?? "";

  it("keeps the per-second countdown out of the live alert", () => {
    // Exactly one live region in the notice, on a span, not the whole paragraph.
    expect(body.match(/role="(alert|status)"/g) ?? []).toHaveLength(1);
    expect(body).not.toMatch(/<p[^>]*role="alert"/);
    expect(alertLine).toContain("offlineAnnouncement(");
    expect(alertLine).not.toContain("offlineCountdown(");
    // The ticking half is rendered, but outside the live region.
    expect(countdownLine).toContain("offlineCountdown(");
    expect(countdownLine).not.toContain('role="alert"');
  });

  it("announces the offline state in a sentence that does not change", () => {
    const alert = offlineAnnouncement({ misses: 3, offline: true });
    expect(alert).toContain("Offline");
    expect(alert).not.toMatch(/\d/);
    // Same sentence on every attempt, so the assertive region fires once.
    expect(offlineAnnouncement({ misses: 9, offline: true })).toBe(alert);
    // The countdown is the part that moves, and it lives outside the region.
    expect(offlineCountdown({ misses: 9, offline: true }, 4000, true)).toContain("4s");
    expect(alert).not.toContain("4s");
    expect(offlineAnnouncement({ misses: 0, offline: false })).toBe("");
  });

  it("shows a due retry as 'now' instead of 'in 0s'", () => {
    expect(offlineCountdown({ misses: 3, offline: true }, 0, false)).toContain("now");
    expect(offlineCountdown({ misses: 3, offline: true }, 0, false)).not.toContain("0s");
  });
});

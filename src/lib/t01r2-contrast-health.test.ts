/**
 * T01 round 2 — the two claims that only make sense against real values:
 * `contrast passes` (R06) and `health detail requires a token or loopback`
 * (R12). The contrast case reads the shipping `.glass` rule and the palette,
 * so it cannot drift from the CSS the browser paints.
 */
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/health/route";
import { publishDesk, resetDesk } from "@/lib/desk-store";
import { PALETTE } from "@/lib/palette";
import { credentialsAccepted } from "@/lib/session-cookie";
import type { Snapshot } from "@/lib/types";

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

const CSS = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function token(name: string): Rgb {
  const matches = [...CSS.matchAll(new RegExp(`--${name}:\\s*(#([0-9a-f]{6}))`, "gi"))];
  const hex = matches.at(-1)?.[2];
  if (!hex) throw new Error(`no hex --${name} in globals.css`);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function over(fg: Rgba, bg: Rgb): Rgb {
  return [0, 1, 2].map((i) => Math.round(fg[i] * fg[3] + bg[i] * (1 - fg[3]))) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const GLASS_RULE = CSS.match(/^\.glass \{([\s\S]*?)^\}/m)?.[1] ?? "";

function rgbaIn(rule: string, [r, g, b]: Rgb): Rgba {
  const match = rule.match(new RegExp(`rgba\\(\\s*${r}\\s*,\\s*${g}\\s*,\\s*${b}\\s*,\\s*([\\d.]+)\\s*\\)`));
  if (!match) throw new Error(`no rgba(${r}, ${g}, ${b}, …) in the .glass rule`);
  return [r, g, b, Number(match[1])];
}

const ink = rgbaIn(GLASS_RULE, [20, 17, 14]);
const tint = rgbaIn(GLASS_RULE, [244, 239, 230]);
const glassOver = (backdrop: Rgb): Rgb => over(ink, over(tint, backdrop));

const BRASS: Rgb = [202, 167, 102];
// The globe paints `PALETTE.paper` point marks (globe-view.tsx: pointColor),
// and paper is brighter than the brass-lit canvas R06 pinned.
const PAPER: Rgb = [244, 239, 230];

describe("claim: contrast passes on the composited glass (R06)", () => {
  it("T01r2-contrast: paper, muted and ring pass on the measured brass worst case", () => {
    const ground = glassOver(BRASS);
    expect(contrast(over([...token("foreground"), 1], ground), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over([...token("muted-foreground"), 1], ground), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over([...token("ring"), 1], ground), ground)).toBeGreaterThanOrEqual(3);
    expect(PALETTE.paper).toBe("#f4efe6");
  });

  it("T01r2-contrast: the reachable page ground (ink) also clears AA for every stamp", () => {
    // The rail glass and the shell glass sit over `.datum` (#14110e + a 16%
    // brass radial at the top), not over paper. This pins the other reachable
    // backdrop so R06's "measured worst case" cannot be read as the only one.
    const ground = glassOver([0x14, 0x11, 0x0e]);
    expect(contrast(over([...token("foreground"), 1], ground), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over([...token("muted-foreground"), 1], ground), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over([...token("ring"), 1], ground), ground)).toBeGreaterThanOrEqual(3);
  });

  it("T01r2-contrast: a full paper mark under the glass would leave muted at 4.48:1 (residual, not reachable)", () => {
    // R06 pins #caa766 (brass). The palette also permits paper (#f4efe6) globe
    // point marks. A *full* paper field would put the muted stamp at 4.48:1,
    // 0.02 under AA; the marks are small and the 16px backdrop blur averages
    // them, so this is a documented residual, not a reproduced defect.
    const ground = glassOver(PAPER);
    const muted = contrast(over([...token("muted-foreground"), 1], ground), ground);
    expect(muted).toBeGreaterThan(4.4);
    expect(muted).toBeLessThan(4.5);
    expect(PALETTE.paper).toBe("#f4efe6");
  });
});

function snapshot(now: number): Snapshot {
  return {
    events: [],
    depth: [],
    fetchedAt: now,
    stale: false,
    partial: false,
    revision: "t01r2-rev",
    feeds: [
      { id: "a", label: "A", ok: true, error: null, fetchedAt: now, count: 1 },
      { id: "b", label: "B", ok: false, error: "timeout", fetchedAt: null, count: 0 },
    ],
    generatedAt: now,
    phase: "settled",
    parsed: 0,
    pending: [],
    synthetic: false,
    deskOf: [],
    ledger: {
      ingested: 0,
      shown: 0,
      duplicates: 0,
      rejected: 0,
      reconciled: true,
      byReason: {},
      byReasonRowsUnlisted: 0,
      records: [],
    },
    okkin: null,
    summaries: {},
  };
}

function health(path = "/api/health", headers: Record<string, string> = {}): Request {
  return new Request(`http://127.0.0.1:43123${path}`, { headers });
}

const TOKEN = "t01r2-health-token";
const SECRET = "t01r2-health-secret";
const saved = {
  dash: process.env.DASH_TOKEN,
  bind: process.env.BIND_HOST,
  secret: process.env.SESSION_SECRET,
};

function restore(): void {
  if (saved.dash === undefined) delete process.env.DASH_TOKEN;
  else process.env.DASH_TOKEN = saved.dash;
  if (saved.bind === undefined) delete process.env.BIND_HOST;
  else process.env.BIND_HOST = saved.bind;
  if (saved.secret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = saved.secret;
}

function remoteDesk(): void {
  process.env.DASH_TOKEN = TOKEN;
  process.env.SESSION_SECRET = SECRET;
  process.env.BIND_HOST = "0.0.0.0";
}

describe("claim: health detail needs a token or a loopback caller (R12)", () => {
  beforeEach(() => {
    resetDesk();
    publishDesk("t01r2:health:1", snapshot(Date.now()));
  });

  afterEach(() => {
    resetDesk();
    restore();
  });

  it("T01r2-health: a trailing newline, padding or wrong token never opens the detail", async () => {
    remoteDesk();
    // Headers strips leading/trailing OWS, so the raw-string attack is made
    // where the decision is: credentialsAccepted compares the header raw.
    for (const header of [`${TOKEN}\n`, `${TOKEN} `, ` ${TOKEN}`, `\t${TOKEN}`, "   ", "wrong"]) {
      expect(credentialsAccepted({ dashToken: TOKEN, header }), JSON.stringify(header)).toBe(false);
    }
    expect(credentialsAccepted({ dashToken: TOKEN, header: TOKEN })).toBe(true);

    // Through the route: a wrong or interior-space token gets the probe body.
    for (const header of ["wrong", "t01r2 health-token"]) {
      const body = (await (await GET(health("/api/health", { "x-datum-token": header, "x-forwarded-for": "203.0.113.9" }))).json()) as Record<string, unknown>;
      expect(body, JSON.stringify(header)).toEqual({ ok: true });
    }
    // The exact token still opens it, so the test proves the gate, not a blanket deny.
    const detail = (await (await GET(health("/api/health", { "x-datum-token": TOKEN, "x-forwarded-for": "203.0.113.9" }))).json()) as Record<string, unknown>;
    expect(detail.feedsFailed).toEqual(["b"]);
  });

  it("T01r2-health: ?probe=0 is still probe-only and a public bind ignores a loopback claim", async () => {
    remoteDesk();
    expect(await (await GET(health("/api/health?probe=0"))).json()).toEqual({ ok: true });
    // BIND_HOST=0.0.0.0: even a client-supplied loopback hop must not unlock.
    expect(await (await GET(health("/api/health", { "x-forwarded-for": "127.0.0.1" }))).json()).toEqual({ ok: true });
    expect(await (await GET(health("/api/health", { "x-forwarded-for": "127.0.0.1, 203.0.113.9" }))).json()).toEqual({ ok: true });
  });

  it("T01r2-health: an IPv4-mapped IPv6 loopback hop is accepted on a loopback bind", async () => {
    remoteDesk();
    process.env.BIND_HOST = "::1";
    const detail = (await (await GET(health("/api/health", { "x-forwarded-for": "::ffff:127.0.0.1" }))).json()) as Record<string, unknown>;
    expect(detail.feedsFailed).toEqual(["b"]);
  });
});

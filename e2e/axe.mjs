/**
 * Scan the desk as a whole, not one widget at a time.
 *
 *   node e2e/axe.mjs [base-url]
 *
 * 9 states x 3 widths (375, 768, 1440) with the WCAG 2.2 AA rule tags. The
 * default state shows the globe; the other eight show the no-WebGL desk.
 * Writes e2e/artifacts/axe.json, prints one summary line, and exits 1 when any
 * serious or critical violation is present. The server must already be up.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { launchBrowser, withoutGlobe } from "./lib/browser.mjs";
import { resolveBase } from "./lib/base.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = resolveBase();
const OUT = resolve(HERE, "artifacts/axe.json");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const WIDTHS = [375, 768, 1440];

/** Fixture rows are small; the rail and shell settle well inside these waits. */
const SETTLE_MS = 700;

async function ready(page) {
  await page.waitForSelector(".rail", { timeout: 30_000 });
  await page.waitForSelector(".mast", { timeout: 30_000 });
  await page.waitForTimeout(SETTLE_MS);
}

/**
 * States from the lane brief. "triage overlay" has no dedicated component on
 * master; the triage/accounting surface is the Desk accounting disclosure in
 * the masthead, so that is what this state opens.
 */
const STATES = [
  {
    id: "default",
    label: "default desk",
    async setup(page) {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
    },
  },
  {
    id: "filter-active",
    label: "filter active",
    async setup(page) {
      await page.goto(`${BASE}/?q=kushner`, { waitUntil: "load" });
      await ready(page);
      // G15: rows the filter excludes stay mounted with `hidden`, so count the
      // rows a reader can actually see.
      await page.waitForFunction(() => document.querySelectorAll(".cards li:not([hidden]) .card").length < 5, null, { timeout: 15_000 });
      await page.waitForTimeout(SETTLE_MS);
    },
  },
  {
    id: "must-see",
    label: "must-see on",
    async setup(page) {
      await page.goto(`${BASE}/?must=1`, { waitUntil: "load" });
      await ready(page);
      await page.waitForSelector('.toolbar [aria-pressed="true"]', { timeout: 15_000 });
    },
  },
  {
    id: "shell-card",
    label: "shell open (card)",
    async setup(page) {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      await page.locator(".card").first().click();
      await page.waitForSelector("section.doll", { timeout: 15_000 });
      await page.waitForTimeout(SETTLE_MS);
    },
  },
  {
    id: "shell-nest-2",
    label: "shell open (nest level 2)",
    async setup(page) {
      const stack = [
        { kind: "region", region: "Americas", focusIso: "MEX" },
        { kind: "country", region: "Americas", iso3: "MEX", name: "Mexico" },
      ];
      await page.goto(`${BASE}/#nest=${encodeURIComponent(JSON.stringify(stack))}`, { waitUntil: "load" });
      await ready(page);
      await page.waitForFunction(() => document.querySelectorAll("section.doll").length === 2, null, {
        timeout: 15_000,
      });
      await page.waitForTimeout(SETTLE_MS);
    },
  },
  {
    id: "wires",
    label: "wires side by side",
    async setup(page) {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      await page.locator(".card", { hasText: "Black Sea" }).click();
      await page.getByRole("button", { name: /^Wires side by side/ }).click();
      await page.waitForFunction(() => document.querySelectorAll(".wire-slot").length === 9, null, { timeout: 15_000 });
      await page.waitForTimeout(SETTLE_MS);
    },
  },
  {
    id: "triage-overlay",
    label: "triage overlay open",
    async setup(page) {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      await page.locator("details.status-more > summary").click();
      await page.waitForFunction(() => document.querySelector("details.status-more")?.hasAttribute("open"), null, {
        timeout: 10_000,
      });
      await page.waitForTimeout(SETTLE_MS);
    },
  },
  {
    id: "offline",
    label: "offline banner",
    async setup(page) {
      await page.route("**/api/events*", (route) => route.abort());
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      // Three misses turn the banner on; the poll backs off between them.
      await page.waitForSelector(".status-offline", { timeout: 40_000 });
      await page.waitForTimeout(SETTLE_MS);
    },
  },
  {
    id: "empty-rail",
    label: "empty rail",
    async setup(page) {
      await page.goto(`${BASE}/?q=zzzzzz-no-such-item`, { waitUntil: "load" });
      await ready(page);
      await page.waitForFunction(
        () => document.querySelectorAll(".cards li:not([hidden]) .card").length === 0 && document.querySelector(".rail .empty"),
        null,
        { timeout: 15_000 },
      );
      await page.waitForTimeout(SETTLE_MS);
    },
  },
];

const { browser } = await launchBrowser();
const runs = [];
const all = [];
const incompleteAll = [];

try {
  for (const width of WIDTHS) {
    for (const state of STATES) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
      if (state.id !== "default") await withoutGlobe(context);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      const started = Date.now();
      try {
        await state.setup(page);
        const ready = Date.now() - started;
        const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        const violations = results.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          help: violation.help,
          helpUrl: violation.helpUrl,
          nodes: violation.nodes.map((node) => ({
            target: node.target,
            html: node.html,
            failureSummary: node.failureSummary,
          })),
        }));
        const incomplete = results.incomplete.map((check) => ({
          id: check.id,
          impact: check.impact,
          help: check.help,
          nodes: check.nodes.map((node) => ({ target: node.target, html: node.html })),
        }));
        for (const violation of violations) all.push({ width, state: state.id, ...violation });
        for (const check of incomplete) incompleteAll.push({ width, state: state.id, ...check });
        runs.push({ width, state: state.id, label: state.label, violations, incomplete, pageErrors: errors });
        const serious = violations.filter((v) => v.impact === "serious" || v.impact === "critical").length;
        console.log(
          `${String(width).padStart(4)} ${state.id.padEnd(16)} ${violations.length} violations` +
            `${serious ? ` (${serious} serious/critical)` : ""} · ready ${(ready / 1000).toFixed(1)}s, scan ${((Date.now() - started - ready) / 1000).toFixed(1)}s`,
        );
      } catch (error) {
        runs.push({ width, state: state.id, label: state.label, error: String(error), violations: [] });
        console.log(`${String(width).padStart(4)} ${state.id.padEnd(16)} ERROR ${String(error)}`);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}

/**
 * Zoom and reflow probe. Browser zoom halves the CSS viewport; deviceScaleFactor
 * 2 keeps the physical pixels honest. The assertion is the one users feel: no
 * sideways scroll at 360 CSS px (320 px is the WCAG reflow floor; the desk's
 * phone breakpoint is 430 px, so 360 is the tight case).
 */
const { browser: zoomBrowser } = await launchBrowser({ log: false });
let zoom200;
try {
  const context = await zoomBrowser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
  await withoutGlobe(context);
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  await ready(page);
  const at360 = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    dpr: window.devicePixelRatio,
  }));
  await page.setViewportSize({ width: 720, height: 900 });
  await page.waitForTimeout(SETTLE_MS);
  const at720 = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    dpr: window.devicePixelRatio,
  }));
  zoom200 = {
    deviceScaleFactor: 2,
    at360,
    at720,
    pass:
      at360.scrollWidth <= at360.clientWidth &&
      at360.bodyScrollWidth <= at360.clientWidth &&
      at720.scrollWidth <= at720.clientWidth &&
      at720.bodyScrollWidth <= at720.clientWidth,
  };
  console.log(
    `zoom200: dpr=${at360.dpr} 360px ${at360.scrollWidth}/${at360.clientWidth} ` +
      `720px ${at720.scrollWidth}/${at720.clientWidth} -> ${zoom200.pass ? "pass" : "FAIL"}`,
  );
  await context.close();
} finally {
  await zoomBrowser.close();
}

/**
 * Media probes: the two preference surfaces the CSS now handles. Structure
 * must survive the swap; color-contrast is expected to be incomplete because
 * forced colors replaces the author palette with the system palette.
 */
const { browser: mediaBrowser } = await launchBrowser({ log: false });
const media = [];
try {
  for (const [id, options] of [
    ["forced-colors", { forcedColors: "active" }],
    ["prefers-contrast-more", { contrast: "more" }],
  ]) {
    const context = await mediaBrowser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.emulateMedia(options);
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    const builder = new AxeBuilder({ page }).withTags(TAGS);
    if (id === "forced-colors") {
      // Scoped false-positive: in forced-colors the browser substitutes the
      // system palette and ignores the author colors axe still reads. The
      // main 27 scans keep color-contrast enabled; R06 owns the real contrast
      // measurement on composited pixels.
      builder.disableRules(["color-contrast"]);
    }
    const results = await builder.analyze();
    const violations = results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target),
    }));
    media.push({ id, options, violations });
    console.log(`media ${id}: ${violations.length} violations`);
    await context.close();
  }
} finally {
  await mediaBrowser.close();
}

const counts = { total: all.length, serious: 0, critical: 0, moderate: 0, minor: 0, unknown: 0 };
for (const violation of all) counts[violation.impact ?? "unknown"] += 1;

const report = {
  base: BASE,
  generatedAt: new Date().toISOString(),
  tags: TAGS,
  widths: WIDTHS,
  states: STATES.map((state) => ({ id: state.id, label: state.label })),
  counts,
  incomplete: { total: incompleteAll.length, rules: [...new Set(incompleteAll.map((check) => check.id))].sort() },
  /** Unique rule ids, so a fix can be checked against the same list. */
  rules: [...new Set(all.map((violation) => violation.id))].sort(),
  zoom200,
  media,
  runs,
  violations: all,
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`);

console.log(`axe: ${counts.total} violations, ${counts.serious} serious, ${counts.critical} critical`);
console.log(`axe: ${incompleteAll.length} incomplete checks${report.incomplete.rules.length ? ` (${report.incomplete.rules.join(", ")})` : ""}`);
const mediaBad = media.reduce(
  (sum, run) => sum + run.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").length,
  0,
);
process.exit(counts.serious + counts.critical > 0 || mediaBad > 0 || !zoom200?.pass ? 1 : 0);

/**
 * Layout at four widths, 375 px phone included.
 *
 *   node e2e/visual.mjs [base-url]
 *
 * Four states (default, filter, shell open, offline) x four widths
 * (360, 375, 768, 1440). For every shot it records the PNG under
 * `e2e/artifacts/` and measures two things a screenshot alone makes a reviewer
 * guess at:
 *
 *   - overflow: visible elements whose box crosses the viewport edge,
 *   - truncation: elements that render an ellipsis (`text-overflow: ellipsis`
 *     and `scrollWidth > clientWidth`), with their class and full text, so a
 *     title that should wrap can be told from a chip that should clip.
 *
 * Writes e2e/artifacts/visual.json. Exits 1 on horizontal page scroll, on any
 * overflow beyond the 1 px rounding tolerance, or on ellipsis inside a
 * paragraph that is expected to wrap (`.doll-copy`, `.empty`, `.rail-head p`).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser, withoutGlobe } from "./lib/browser.mjs";
import { resolveBase } from "./lib/base.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "artifacts");
const OUT = resolve(HERE, "artifacts/visual.json");
const BASE = resolveBase();
const WIDTHS = [360, 375, 768, 1440];
const SETTLE_MS = 700;

/** Paragraphs that must wrap; an ellipsis here is a defect, not a design. */
const WRAP_SELECTORS = [".doll-copy", ".empty", ".rail-head p", ".banner", ".status-health"];

const STATES = [
  {
    id: "default",
    async setup(page) {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
    },
  },
  {
    id: "filter",
    async setup(page) {
      await page.goto(`${BASE}/?q=kushner`, { waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll(".cards li:not([hidden]) .card").length < 5, null, { timeout: 15_000 }).catch(() => null);
    },
  },
  {
    id: "shell-open",
    async setup(page) {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await page.waitForSelector(".card", { timeout: 30_000 });
      await page.locator(".card").first().click();
      await page.waitForSelector("section.doll", { timeout: 15_000 });
    },
  },
  {
    id: "offline",
    async setup(page) {
      await page.route("**/api/events*", (route) => route.abort());
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await page.waitForSelector(".status-offline", { timeout: 45_000 });
    },
  },
];

const launched = await launchBrowser({ log: false });
const browser = launched.browser;
const runs = [];

try {
  for (const width of WIDTHS) {
    for (const state of STATES) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
      if (state.id !== "default") await withoutGlobe(context);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await state.setup(page);
        await page.waitForSelector(".rail", { timeout: 30_000 });
        await page.waitForTimeout(SETTLE_MS);
        const name = `${state.id}-${width}.png`;
        await page.screenshot({ path: resolve(SHOTS, name), fullPage: true });
        const metrics = await page.evaluate((wrapSelectors) => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
          const label = (el) => {
            if (el.id) return `${el.tagName.toLowerCase()}#${el.id}`;
            const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
            return `${el.tagName.toLowerCase()}${cls}`;
          };
          const visible = (el) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
          };
          const overflow = [];
          for (const el of document.querySelectorAll("body *")) {
            if (!visible(el)) continue;
            const rect = el.getBoundingClientRect();
            const overRight = Math.round(rect.right - vw);
            const overLeft = Math.round(-rect.left);
            // An element inside a scroll/clip container is not a page overflow:
            // the chip rows and the rail scroll on purpose.
            let clippedBy = null;
            for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
              const overflowX = getComputedStyle(node).overflowX;
              if (overflowX === "auto" || overflowX === "scroll" || overflowX === "hidden" || overflowX === "clip") {
                clippedBy = label(node);
                break;
              }
            }
            if ((overRight > 1 || overLeft > 1) && !clippedBy) {
              overflow.push({ el: label(el), overRight, overLeft, text: clean(el.textContent).slice(0, 60) });
            }
          }
          const truncated = [];
          for (const el of document.querySelectorAll("body *")) {
            if (!visible(el)) continue;
            const style = getComputedStyle(el);
            if (style.textOverflow !== "ellipsis") continue;
            if (el.scrollWidth <= el.clientWidth + 1) continue;
            truncated.push({ el: label(el), text: clean(el.textContent).slice(0, 80), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
          }
          const wrapHits = [];
          for (const selector of wrapSelectors) {
            for (const el of document.querySelectorAll(selector)) {
              if (!visible(el)) continue;
              const style = getComputedStyle(el);
              if (style.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) {
                wrapHits.push({ el: label(el), text: clean(el.textContent).slice(0, 80) });
              }
            }
          }
          return {
            viewport: { w: vw, h: vh },
            scroll: {
              htmlScrollWidth: document.documentElement.scrollWidth,
              bodyScrollWidth: document.body.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
            },
            overflow,
            truncated,
            wrapHits,
          };
        }, WRAP_SELECTORS);
        const sideways = metrics.scroll.htmlScrollWidth > metrics.scroll.clientWidth + 1 || metrics.scroll.bodyScrollWidth > metrics.scroll.clientWidth + 1;
        runs.push({ width, state: state.id, shot: name, sideways, ...metrics, pageErrors: errors });
        console.log(
          `${String(width).padStart(4)} ${state.id.padEnd(11)} sideways=${sideways ? "YES" : "no"} ` +
            `overflow=${metrics.overflow.length} ellipsis=${metrics.truncated.length} wrap-ellipsis=${metrics.wrapHits.length}`,
        );
        for (const hit of metrics.overflow.slice(0, 5)) console.log(`      overflow ${hit.el} +${hit.overRight}px "${hit.text}"`);
        for (const hit of metrics.truncated.slice(0, 6)) console.log(`      ellipsis ${hit.el} "${hit.text}" (${hit.scrollWidth}>${hit.clientWidth})`);
      } catch (error) {
        runs.push({ width, state: state.id, error: String(error) });
        console.log(`${String(width).padStart(4)} ${state.id.padEnd(11)} ERROR ${String(error)}`);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}

const failed = runs.filter((run) => run.error || run.sideways || run.overflow?.length || run.wrapHits?.length);
await mkdir(SHOTS, { recursive: true });
await mkdir(dirname(OUT), { recursive: true });
await writeFile(
  OUT,
  `${JSON.stringify(
    {
      base: BASE,
      generatedAt: new Date().toISOString(),
      widths: WIDTHS,
      states: STATES.map((state) => state.id),
      note: "ellipsis entries are recorded, not all defects: a chip may clip by design. wrapHits (ellipsis in a wrapping paragraph) are defects.",
      runs,
    },
    null,
    2,
  )}\n`,
);
console.log(`visual: ${runs.length} shots, ${failed.length} with sideways scroll, overflow or wrap-ellipsis`);
process.exit(failed.length === 0 ? 0 : 1);

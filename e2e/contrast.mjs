/**
 * Contrast on composited pixels, not tokens.
 *
 * A ratio computed from `--foreground` alone is not the ratio a reader sees:
 * `.glass` is translucent and sits over a live globe, so the ground under the
 * text is whatever the canvas painted there. This script screenshots each text run and the same box with the text hidden, and computes
 * WCAG 2.x contrast from the two measured sRGB colours.
 *
 *   node e2e/contrast.mjs
 *
 * Exit 1 when any text pair is below 4.5:1 or any UI pair below 3:1.
 *
 * The globe turns, so the `.glass` pairs are measured over a fixed worst-case
 * backdrop: #caa766, the brightest brass-lit globe pixel.
 * The CSS stack (8% paper tint, backdrop blur, 72% ink base) is the real stack;
 * only the canvas pixels behind it are pinned. That is the honest worst case:
 * if the glass passes on brass it passes on the dark stage too.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { resolveBase } from "./lib/base.mjs";
import { launchBrowser, withoutGlobe } from "./lib/browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = resolve(HERE, "artifacts");
const BASE = resolveBase();
const WORST_CANVAS = "#caa766";
const VIEWPORT = { width: 1440, height: 900 };

mkdirSync(ARTIFACTS, { recursive: true });

/* ------------------------------------------------------------------ colour */

const channel = (v) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const rgbCss = (s) => {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/* ------------------------------------------------------------------- pixels */

async function shot(page, box) {
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const width = Math.max(1, Math.min(VIEWPORT.width - x, Math.ceil(box.width)));
  const height = Math.max(1, Math.min(VIEWPORT.height - y, Math.ceil(box.height)));
  const buf = await page.screenshot({ clip: { x, y, width, height }, animations: "disabled" });
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function eachPixel(pix, fn) {
  for (let i = 0; i < pix.data.length; i += 4) {
    if (pix.data[i + 3] < 128) continue;
    fn(pix.data[i], pix.data[i + 1], pix.data[i + 2]);
  }
}

/** Median colour: the ground a reader sees under most of the box. */
function medianColour(pix) {
  const rs = [];
  const gs = [];
  const bs = [];
  eachPixel(pix, (r, g, b) => {
    rs.push(r);
    gs.push(g);
    bs.push(b);
  });
  const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  return [mid(rs), mid(gs), mid(bs)];
}

/** Mean of the brightest (dir=1) or darkest (dir=-1) 1% of pixels. */

/**
 * The text core: the pixels furthest from the ground. Antialiasing blends the
 * glyph edge into the ground, so an average of the box is a colour no reader
 * ever sees; the top 1% distance cluster is the painted ink.
 */
function textColour(pix, ground) {
  const rows = [];
  eachPixel(pix, (r, g, b) => {
    const d = (r - ground[0]) ** 2 + (g - ground[1]) ** 2 + (b - ground[2]) ** 2;
    rows.push([r, g, b, d]);
  });
  rows.sort((a, b) => b[3] - a[3]);
  const take = rows.slice(0, Math.max(4, Math.ceil(rows.length * 0.01)));
  return [0, 1, 2].map((c) => take.reduce((sum, row) => sum + row[c], 0) / take.length);
}

/**
 * The ground directly under the glyphs, not the whole box. A paragraph's box
 * also contains the rail scrollbar, which is a control, not the text ground;
 * counting it as "background" would fail a sentence whose letters never touch
 * it. Glyph pixels are those that differ from the box median by more than 40
 * in sRGB distance.
 */
function groundUnderText(textPix, groundPix) {
  const under = [];
  const box = [];
  for (let i = 0; i < textPix.data.length; i += 4) {
    if (textPix.data[i + 3] < 128 || groundPix.data[i + 3] < 128) continue;
    const r = textPix.data[i];
    const g = textPix.data[i + 1];
    const b = textPix.data[i + 2];
    const gr = groundPix.data[i];
    const gg = groundPix.data[i + 1];
    const gb = groundPix.data[i + 2];
    box.push([gr, gg, gb]);
    // A glyph pixel is one that changed when the text was hidden. Static UI in
    // the same box (a scrollbar thumb) does not change, so it is not text and
    // its ground is not the ground under the letters.
    const changed = (r - gr) ** 2 + (g - gg) ** 2 + (b - gb) ** 2;
    if (changed > 40 * 40) under.push([gr, gg, gb]);
  }
  const rows = under.length >= 10 ? under : box;
  const mid = (c) => rows.map((row) => row[c]).sort((a, b) => a - b)[rows.length >> 1];
  const median = [mid(0), mid(1), mid(2)];
  const sorted = [...rows].sort((a, b) => luminance(a) - luminance(b));
  const take = sorted.slice(0, Math.max(4, Math.ceil(sorted.length * 0.01)));
  const dark = [0, 1, 2].map((c) => take.reduce((sum, row) => sum + row[c], 0) / take.length);
  const brightTake = sorted.slice(-Math.max(4, Math.ceil(sorted.length * 0.01)));
  const bright = [0, 1, 2].map((c) => brightTake.reduce((sum, row) => sum + row[c], 0) / brightTake.length);
  return { median, dark, bright, samples: rows.length, underGlyphs: under.length >= 10 };
}

/* --------------------------------------------------------------------- pairs */

async function hideText(locator, hidden) {
  await locator.evaluate((el, hide) => {
    if (hide) {
      el.dataset.contrastColour = el.style.color;
      el.dataset.contrastShadow = el.style.textShadow;
      el.style.color = "transparent";
      el.style.textShadow = "none";
    } else {
      el.style.color = el.dataset.contrastColour ?? "";
      el.style.textShadow = el.dataset.contrastShadow ?? "";
      delete el.dataset.contrastColour;
      delete el.dataset.contrastShadow;
    }
  }, hidden);
  await locator.page().evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function measureText(page, locator, pair) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${pair.id}: no box for ${pair.selector}`);
  const css = await locator.evaluate((el) => getComputedStyle(el).color);
  const cssRgb = rgbCss(css);
  const textPix = await shot(page, box);
  await hideText(locator, true);
  const groundPix = await shot(page, box);
  await hideText(locator, false);

  const ground = medianColour(groundPix);
  const fg = textColour(textPix, ground);
  const under = groundUnderText(textPix, groundPix);
  const lightText = cssRgb ? luminance(cssRgb) >= luminance(under.median) : luminance(fg) >= luminance(under.median);
  const worst = lightText ? under.bright : under.dark;
  return {
    ...pair,
    fg: hex(fg),
    fgCss: css,
    bg: hex(under.median),
    bgWorst: hex(worst),
    ratio: Number(contrast(fg, worst).toFixed(2)),
    ratioMedian: Number(contrast(fg, under.median).toFixed(2)),
    groundSamples: under.samples,
    groundUnderGlyphs: under.underGlyphs,
    pass: contrast(fg, worst) >= pair.threshold,
  };
}

/**
 * UI pair: focus the control, then find the ring in the 8 px band around its
 * border box. The ring is the pixels furthest from the surrounding surface.
 */
async function measureRing(page, locator, pair) {
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate((el) => {
    el.focus({ focusVisible: true });
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const active = await locator.evaluate((el) => document.activeElement === el);
  if (!active) throw new Error(`${pair.id}: ${pair.selector} did not take focus`);
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${pair.id}: no box for ${pair.selector}`);
  const pad = 8;
  const outer = { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 };
  const pix = await shot(page, outer);

  const bgRows = [];
  const ringRows = [];
  const left = box.x - Math.max(0, Math.floor(outer.x));
  const top = box.y - Math.max(0, Math.floor(outer.y));
  for (let y = 0; y < pix.height; y += 1) {
    for (let x = 0; x < pix.width; x += 1) {
      const i = (y * pix.width + x) * 4;
      if (pix.data[i + 3] < 128) continue;
      const inElement = x >= left && x < left + box.width && y >= top && y < top + box.height;
      const r = pix.data[i];
      const g = pix.data[i + 1];
      const b = pix.data[i + 2];
      // The outer 2 px frame is the surface the ring is drawn against.
      if (x < 2 || y < 2 || x >= pix.width - 2 || y >= pix.height - 2) bgRows.push([r, g, b]);
      else if (!inElement) ringRows.push([r, g, b, luminance([r, g, b])]);
    }
  }
  const mid = (rows, c) => rows.map((row) => row[c]).sort((a, b) => a - b)[rows.length >> 1];
  const bg = [mid(bgRows, 0), mid(bgRows, 1), mid(bgRows, 2)];
  ringRows.sort((a, b) => {
    const da = (a[0] - bg[0]) ** 2 + (a[1] - bg[1]) ** 2 + (a[2] - bg[2]) ** 2;
    const db = (b[0] - bg[0]) ** 2 + (b[1] - bg[1]) ** 2 + (b[2] - bg[2]) ** 2;
    return db - da;
  });
  const take = ringRows.slice(0, Math.max(4, Math.ceil(ringRows.length * 0.02)));
  const ring = [0, 1, 2].map((c) => take.reduce((sum, row) => sum + row[c], 0) / take.length);
  return {
    ...pair,
    fg: hex(ring),
    fgCss: await locator.evaluate((el) => getComputedStyle(el).getPropertyValue("--ring").trim() || getComputedStyle(el).outlineColor),
    bg: hex(bg),
    bgWorst: hex(bg),
    ratio: Number(contrast(ring, bg).toFixed(2)),
    ratioMedian: Number(contrast(ring, bg).toFixed(2)),
    pass: contrast(ring, bg) >= pair.threshold,
  };
}

/* ---------------------------------------------------------------------- main */

let browser;
const pairs = [];
try {
  ({ browser } = await launchBrowser());
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await withoutGlobe(context);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 60_000 });
  await page.waitForTimeout(1200);

  const first = (selector) => page.locator(selector).first();

  // 1. Card text over the rail glass.
  pairs.push(await measureText(page, first(".card-title"), {
    id: "rail-row-title", selector: ".card-title", kind: "text", threshold: 4.5,
    note: "paper on the card tint over the rail glass over the page ground",
  }));
  pairs.push(await measureText(page, first(".card-meta"), {
    id: "muted-meta", selector: ".card-meta", kind: "text", threshold: 4.5,
    note: "muted meta text on the same card ground",
  }));
  pairs.push(await measureText(page, first('.must-flag [data-slot="badge"]'), {
    id: "seal-badge", selector: '.must-flag [data-slot="badge"]', kind: "text", threshold: 4.5,
    note: "paper text on the solid --destructive seal fill",
  }));

  // 2. Focus ring on the page ground. `focus({focusVisible:true})` is Chromium's
  //    way to paint :focus-visible without guessing the keyboard heuristic.
  const toolbarButtons = page.locator('.toolbar [data-slot="button"]');
  pairs.push(await measureRing(page, toolbarButtons.nth(1), {
    id: "focus-ring-page", selector: '.toolbar [data-slot="button"] (outline)', kind: "ui", threshold: 3,
    note: "brass ring against the page ground beside the toolbar",
  }));

  // 3. Empty-state copy: a filter that matches nothing.
  await page.fill('input[type="search"]', "zzzz-no-such-row");
  await page.waitForSelector(".rail .empty", { timeout: 15_000 });
  await page.waitForTimeout(500);
  pairs.push(await measureText(page, first(".rail .empty"), {
    id: "empty-state-copy", selector: ".rail .empty", kind: "text", threshold: 4.5,
    note: "muted empty-state sentence on the rail glass",
  }));
  await page.fill('input[type="search"]', "");
  await page.waitForTimeout(800);

  // 4. One-level nest: read the id from a real click, then open only the first
  //    shell so the glass doll sits directly over the stage (no flat doll under
  //    it). A multi-level stack would hide the canvas behind a 72% ink doll.
  await page.locator(".card").first().click();
  await page.waitForTimeout(500);
  const hash = await page.evaluate(() => location.hash);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  const shells = JSON.parse(decodeURIComponent(hash.replace(/^#nest=/, "")));
  // A record shell cannot be the bottom of the stack (parseStackHash drops a
  // leading event), so the one-level nest is the region shell: the glass
  // surface that actually sits directly on the canvas. An event record sits on
  // a flat region doll, which already supplies a 72% ink ground.
  const one = encodeURIComponent(JSON.stringify([shells[0]]));
  await page.goto(`${BASE}/#nest=${one}`, { waitUntil: "load" });
  await page.waitForSelector("section.doll.glass", { timeout: 30_000 });
  await page.waitForTimeout(800);

  // Pin the canvas behind the glass to the brightest brass-lit globe pixel.
  // The CSS stack (tint, blur, ink base) is untouched; only the backdrop is set.
  await page.evaluate((colour) => {
    const stage = document.querySelector(".stage");
    stage.dataset.contrastBg = stage.style.background;
    stage.style.background = colour;
    for (const el of document.querySelectorAll(".globe-slot, .globe-slot *")) {
      el.dataset.contrastVisibility = el.style.visibility;
      el.style.visibility = "hidden";
    }
  }, WORST_CANVAS);
  await page.waitForTimeout(300);

  pairs.push(await measureText(page, first("section.doll.glass .doll-title"), {
    id: "glass-title-over-canvas", selector: "section.doll.glass .doll-title", kind: "text", threshold: 4.5,
    backdrop: `${WORST_CANVAS} (brightest brass-lit globe pixel)`,
    note: "paper title on translucent .glass over the canvas worst case",
  }));
  pairs.push(await measureText(page, first("section.doll.glass .doll-copy"), {
    id: "glass-muted-over-canvas", selector: "section.doll.glass .doll-copy", kind: "text", threshold: 4.5,
    backdrop: `${WORST_CANVAS} (brightest brass-lit globe pixel)`,
    note: "muted stamp on translucent .glass over the canvas worst case",
  }));

  // 5. Focus ring on the glass surface (the shell's Close button).
  pairs.push(await measureRing(page, first("section.doll.glass [data-slot=\"button\"]"), {
    id: "focus-ring-glass", selector: 'section.doll.glass [data-slot="button"]', kind: "ui", threshold: 3,
    backdrop: `${WORST_CANVAS} under .glass`,
    note: "brass ring against the glass shell",
  }));

  const failed = pairs.filter((pair) => !pair.pass);
  const report = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    method:
      "Playwright screenshots -> sharp raw RGBA. Text colour = mean of the top 1% distance-from-ground cluster (the painted ink, not an antialiased average). Ground = the pixels under the glyphs (pixels that change when the text is hidden) in the same box; ratio uses the worst 1% luminance of that ground. WCAG 2.x sRGB relative luminance.",
    pairs,
    pass: failed.length === 0,
  };
  writeFileSync(resolve(ARTIFACTS, "contrast.json"), `${JSON.stringify(report, null, 2)}\n`);

  console.log(`\n${"pair".padEnd(28)} ${"fg".padEnd(9)} ${"bg".padEnd(9)} ${"worst".padEnd(9)} ${"ratio".padStart(6)} ${"need".padStart(5)}  verdict`);
  for (const pair of pairs) {
    console.log(
      `${pair.id.padEnd(28)} ${pair.fg.padEnd(9)} ${pair.bg.padEnd(9)} ${pair.bgWorst.padEnd(9)} ${String(pair.ratio).padStart(6)} ${String(pair.threshold).padStart(5)}  ${pair.pass ? "PASS" : "FAIL"}`,
    );
  }
  console.log(`\n${pairs.length - failed.length}/${pairs.length} pairs pass; artifacts/contrast.json written`);
  if (failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
}

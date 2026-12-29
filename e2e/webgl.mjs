#!/usr/bin/env node
/**
 * WebGL context loss and restore, forced in a real browser.
 *
 * The globe is the one surface that can die without an exception: the GPU
 * resets, the context is lost, and every later draw is a no-op on a blank
 * canvas. `globe-view.tsx` renders a `role="alert"` banner on `webglcontextlost`
 * and clears it on `webglcontextrestored`; this script forces both events and
 * asserts the copy, the restore, and that the camera is not reset by the
 * recovery (the desk keeps the reader's view).
 *
 *   node e2e/webgl.mjs
 *
 * If the host cannot create a WebGL context at all (headless SwiftShader is
 * present but react-globe.gl may decline), the script records that as
 * `skipped` with the reason and exits 0. In CI, where WebGL is always there, a
 * skip is a failure.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveBase } from "./lib/base.mjs";
import { launchBrowser } from "./lib/browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = resolve(HERE, "artifacts");
const BASE = resolveBase();
mkdirSync(ARTIFACTS, { recursive: true });

const failures = [];
const check = (name, ok, detail) => {
  if (!ok) failures.push(`${name}: ${detail}`);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
};

let browser;
const report = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  skipped: false,
  failures,
  lost: { banner: false },
  restored: { cleared: false },
  camera: { survived: false },
};

try {
  ({ browser } = await launchBrowser());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "load", timeout: 60_000 });
  await page.waitForSelector(".rail", { timeout: 30_000 });

  // The globe is deferred on purpose (idle callback, 600 ms fallback) so the
  // rail paints first. Wait for the canvas before deciding it is absent.
  await page.waitForSelector("canvas", { timeout: 25_000 }).catch(() => null);
  const hasCanvas = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas) return { canvas: false };
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    return { canvas: true, context: Boolean(gl) };
  });

  if (!hasCanvas.canvas || !hasCanvas.context) {
    report.skipped = true;
    report.reason = !hasCanvas.canvas
      ? "no <canvas> in the document (the globe is client-only and did not mount in this run)"
      : "a canvas exists but no WebGL context could be created on this host";
    console.log(`SKIP  WebGL context loss  ${report.reason}`);
  } else {
    // A stored view must exist before the loss, or "the camera survived" is
    // untestable. Try a real drag first (the component persists on control
    // end); if the drag did not persist one, seed the same key the component
    // reads and say so in the artifact. Either way the assertion is the same:
    // the recovery must not wipe or rewrite the reader's view.
    const canvasBox = await page.locator("canvas").first().boundingBox();
    if (canvasBox) {
      await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width / 2 + 90, canvasBox.y + canvasBox.height / 2 + 30, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(400);
    }
    const seeded = await page.evaluate(() => {
      const key = "datum.globe.view";
      const existing = window.sessionStorage.getItem(key);
      if (existing) return { method: "drag", value: existing };
      const value = JSON.stringify({ lat: 21.4, lng: -7.9, altitude: 1.85 });
      window.sessionStorage.setItem(key, value);
      return { method: "seeded", value };
    });
    report.camera = { ...report.camera, before: seeded.value, method: seeded.method };

    const lost = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      const ext = gl.getExtension("WEBGL_lose_context");
      if (!ext) return { forced: false };
      // The extension is gone once the context is lost, so the handle has to
      // outlive the evaluate() call that drops the context.
      window.__datumLoseContext = ext;
      ext.loseContext();
      return { forced: true };
    });
    check("WEBGL_lose_context is available", lost.forced, lost.forced ? "context loss forced" : "extension missing");

    if (lost.forced) {
      const banner = page.locator(".globe-lost");
      await banner.waitFor({ timeout: 10_000 });
      const copy = (await banner.innerText()).replace(/\s+/g, " ").trim();
      report.lost = { banner: copy.length > 0, copy, role: await banner.getAttribute("role") };
      check("a lost context shows an alert banner", copy.length > 0, `"${copy.slice(0, 80)}"`);
      check("the banner is announced as an alert", (await banner.getAttribute("role")) === "alert", "role=alert");

      await page.evaluate(() => {
        window.__datumLoseContext?.restoreContext();
      });
      await page.waitForFunction(() => !document.querySelector(".globe-lost"), null, { timeout: 15_000 });
      check("restore clears the banner", true, "banner removed after restoreContext()");
      report.restored = { cleared: true };

      // The camera the reader chose must survive the recovery: the component
      // stores it in sessionStorage, so the same key after restore is proof
      // that the recovery did not reset the view to the default framing.
      const camera = await page.evaluate(() => window.sessionStorage.getItem("datum.globe.view"));
      report.camera = { ...report.camera, survived: camera === seeded.value && camera !== null, after: camera };
      check("the reader's view survives the recovery", report.camera.survived, `${seeded.method}: ${camera}`);
    }
  }

  await page.screenshot({ path: resolve(ARTIFACTS, "webgl.png") });
  await context.close();
} catch (error) {
  failures.push(`webgl threw: ${error.message}`);
  console.log(`FAIL  webgl  ${error.message}`);
} finally {
  report.pass = failures.length === 0 && !report.skipped;
  writeFileSync(resolve(ARTIFACTS, "webgl.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (browser) await browser.close().catch(() => {});
}

// CI has software WebGL, so a skip there means the globe is broken.
if (report.skipped && process.env.CI) failures.push(report.reason);
if (failures.length > 0) {
  console.log(`webgl: FAIL (${failures.length})`);
  process.exit(1);
}
console.log(report.skipped ? "webgl: SKIPPED (artifact records why)" : "webgl: PASS");

// Headless screenshots of the Datum desk (loopback only).
//   node scripts/screenshot.mjs [--base URL] [--out DIR]
// Writes globe.png (1280x800) and globe-mobile.png (375x812). Fails loudly if
// the globe never resolves WebGL, the rail is empty, or the page overflows.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

// This WSL image has no libnspr4/libnss3/libasound2 and no sudo, so Playwright's
// chromium exits 127 on startup. The same Ubuntu 24.04 .debs were unpacked under
// ~/.local/playwright-libs; point the dynamic loader there (no root needed).
const playwrightLibs = join(homedir(), ".local/playwright-libs");
if (existsSync(playwrightLibs)) {
  process.env.LD_LIBRARY_PATH = [playwrightLibs, process.env.LD_LIBRARY_PATH]
    .filter(Boolean)
    .join(":");
}

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const base = arg("base", "http://127.0.0.1:43123");
const out = arg("out", "e2e/artifacts");

await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: (process.env.DATUM_CHROMIUM ?? "").trim() || undefined,
  args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});

async function shot(name, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base, { waitUntil: "networkidle", timeout: 60_000 });
  const slot = page.locator(".globe-slot").first();
  await slot.waitFor({ state: "visible", timeout: 30_000 });
  const webgl = await page
    .waitForFunction(() => {
      const el = document.querySelector(".globe-slot");
      const value = el?.getAttribute("data-webgl");
      return value && value !== "unknown" ? value : false;
    }, null, { timeout: 30_000 })
    .then((handle) => handle.jsonValue());
  if (webgl === "none") throw new Error(`${name}: WebGL unavailable, canvas would not render`);
  await page.waitForSelector(".globe-slot canvas", { timeout: 20_000 });
  await page.waitForFunction(() => /(\d+) in the window|(\d+) last 24h/.test(document.body.innerText), null, { timeout: 30_000 });
  await page.waitForTimeout(2500); // let tiles and highlights settle
  const railText = await page.evaluate(() => document.body.innerText);
  const rail = Number((railText.match(/(\d+) in the window/) ?? railText.match(/(\d+) last 24h/) ?? [])[1] ?? 0);
  if (!rail) throw new Error(`${name}: rail reports no live items`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: `${out}/${name}`, fullPage: false });
  await page.close();
  return { webgl, rail, overflow, errors };
}

const desktop = await shot("globe.png", 1280, 800);
const mobile = await shot("globe-mobile.png", 375, 812);
await browser.close();
console.log(JSON.stringify({ desktop, mobile }, null, 2));
if (desktop.overflow > 0 || mobile.overflow > 0) throw new Error("horizontal overflow on page");

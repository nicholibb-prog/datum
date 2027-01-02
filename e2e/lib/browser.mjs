/**
 * One place that starts the browser for every check.
 *
 * `DATUM_CHROMIUM` names a Chromium or Chrome program to use instead of the one
 * Playwright downloads (useful where that download is blocked). With it unset,
 * run `npx playwright install chromium` once.
 */
import { chromium } from "playwright";

/** Software WebGL, so the globe draws on a machine with no graphics card (CI). */
const ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

export async function launchBrowser({ log = true } = {}) {
  const executablePath = (process.env.DATUM_CHROMIUM ?? "").trim() || undefined;
  try {
    const browser = await chromium.launch({ executablePath, args: ARGS });
    const label = executablePath ? "Chromium from DATUM_CHROMIUM" : "Playwright Chromium";
    if (log) console.log(`browser: ${label} ${browser.version()}`);
    return { browser, label, version: browser.version() };
  } catch (error) {
    throw new Error(
      `No Chromium could start: ${String(error?.message ?? error).split("\n")[0]}\n` +
        "Install one with `npx playwright install --with-deps chromium`, or point DATUM_CHROMIUM at a Chrome or Chromium program.",
      { cause: error },
    );
  }
}

/**
 * Make a context behave like a browser without WebGL, so the desk shows its
 * country list and never starts the globe.
 *
 * On a machine with no graphics card the globe is drawn by the processor, and a
 * closed page leaves work queued: each following page then waits about ten
 * seconds before it opens. That is what pushed the accessibility scan past its
 * time limit. Checks that are not about the globe use this; the ones that are
 * open it on purpose.
 */
export async function withoutGlobe(context) {
  await context.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(type, ...rest) {
      return /webgl/.test(String(type)) ? null : original.call(this, type, ...rest);
    };
  });
  return context;
}

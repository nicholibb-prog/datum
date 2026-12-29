/**
 * R05 / G13: keyboard-only pass over six desk flows.
 *
 *   node e2e/keyboard.mjs [base-url]
 *
 * Every step records the focus sequence and checks three things:
 *   1. focus is visible (`:focus-visible` and a non-none outline or shadow),
 *   2. Escape never leaves focus on <body>,
 *   3. Tab order follows DOM order.
 *
 * Writes e2e/artifacts/keyboard.json and exits 1 on any failed check.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser, withoutGlobe } from "./lib/browser.mjs";
import { resolveBase } from "./lib/base.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = resolveBase();
const OUT = resolve(HERE, "artifacts/keyboard.json");
const SETTLE_MS = 500;

let checks = 0;
let failures = 0;
const flows = [];

function check(flow, name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  flow.steps.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${flow.id} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function focusInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return { tag: "NONE", body: false, visible: false };
    const cs = getComputedStyle(el);
    const outlineWidth = parseFloat(cs.outlineWidth) || 0;
    const outline = cs.outlineStyle !== "none" && outlineWidth > 0;
    const shadow = cs.boxShadow !== "none" && cs.boxShadow !== "";
    return {
      tag: el.tagName,
      id: el.id || null,
      role: el.getAttribute("role"),
      label: el.getAttribute("aria-label"),
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48),
      outline: `${cs.outlineStyle} ${cs.outlineWidth}`,
      shadow,
      focusVisible: el.matches(":focus-visible"),
      body: el === document.body,
      inNest: Boolean(el.closest(".nest")),
      isCard: el.classList.contains("card"),
      visible: el.matches(":focus-visible") && (outline || shadow),
    };
  });
}

async function record(page, flow, step) {
  const info = await focusInfo(page);
  flow.sequence.push({ step, ...info });
  check(flow, `${step}: focus is not body`, !info.body, `${info.tag} "${info.text}"`);
  check(
    flow,
    `${step}: focus is visible`,
    info.visible,
    `focus-visible=${info.focusVisible} outline="${info.outline}" shadow=${info.shadow}`,
  );
  return info;
}

async function ready(page) {
  await page.waitForSelector(".rail", { timeout: 30_000 });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(SETTLE_MS);
}

const { browser } = await launchBrowser();

try {
  // ---- Flow 1: skip link is the first stop and moves focus to the rail ----
  {
    const flow = { id: "skip-link", steps: [], sequence: [] };
    flows.push(flow);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("Tab");
    const first = await record(page, flow, "first Tab");
    check(flow, "first stop is the skip link", first.tag === "A" && /skip to the rail/i.test(first.text), `${first.tag} "${first.text}"`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const landed = await record(page, flow, "Enter on skip link");
    check(flow, "skip link moves focus to the rail", landed.id === "rail", `id=${landed.id} tag=${landed.tag}`);
    await context.close();
  }

  // ---- Flow 2: Tab order follows DOM order across the toolbar and desks ----
  {
    const flow = { id: "dom-order", steps: [], sequence: [] };
    flows.push(flow);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    // Mark every focusable element in DOM order; then Tab and read the marker.
    const expected = await page.evaluate(() => {
      const selector =
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
      const all = [...document.querySelectorAll(selector)].filter((el) => {
        if (el.closest("[inert]") || el.getAttribute("aria-hidden") === "true") return false;
        if (el.tabIndex < 0 || el.hasAttribute("disabled")) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      all.forEach((el, index) => el.setAttribute("data-r05-order", String(index)));
      return all.map((el, index) => ({
        index,
        tag: el.tagName,
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
      }));
    });
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    const seen = [];
    for (let index = 0; index < Math.min(expected.length, 12); index += 1) {
      await page.keyboard.press("Tab");
      const info = await record(page, flow, `Tab ${index + 1}`);
      const order = await page.evaluate(() => document.activeElement?.getAttribute("data-r05-order") ?? null);
      seen.push({ index: order == null ? null : Number(order), tag: info.tag, text: info.text });
    }
    const matches = seen.every((entry, position) => entry.index === position);
    check(
      flow,
      "Tab order matches DOM order",
      matches,
      `expected ${expected.slice(0, seen.length).map((entry) => entry.index).join(",")} got ${seen.map((entry) => entry.index).join(",")}`,
    );
    check(flow, "the desk has at least 12 keyboard stops", expected.length >= 12, `${expected.length} stops`);
    await context.close();
  }

  // ---- Flow 3: open a card, trap Tab, Escape one level, Escape to opener ----
  {
    const flow = { id: "nest", steps: [], sequence: [] };
    flows.push(flow);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    const opener = page.locator(".card").first();
    const openerText = ((await opener.textContent()) ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
    await opener.focus();
    await record(page, flow, "card focused");
    await page.keyboard.press("Enter");
    await page.waitForSelector("section.doll", { timeout: 10_000 });
    await page.waitForTimeout(SETTLE_MS);
    const opened = await record(page, flow, "card Enter opens the shell");
    check(flow, "focus moves into the shell", opened.inNest, `inNest=${opened.inNest} "${opened.text}"`);
    const before = await page.locator("section.doll").count();
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press("Tab");
      const info = await record(page, flow, `Tab ${index + 1} inside the shell`);
      check(flow, `Tab ${index + 1} stays inside the shell`, info.inNest, `inNest=${info.inNest} "${info.text}"`);
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    const afterOne = await page.locator("section.doll").count();
    const escaped = await record(page, flow, "Escape closes one level");
    check(flow, "Escape closes exactly one level", afterOne === before - 1, `${before} -> ${afterOne}`);
    check(flow, "Escape keeps focus inside the shell", escaped.inNest, `inNest=${escaped.inNest}`);
    let guard = 0;
    while ((await page.locator("section.doll").count()) > 0 && guard < 8) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(350);
      guard += 1;
    }
    const returned = await record(page, flow, "Escape unwinds the stack");
    check(
      flow,
      "focus returns to the opening row, not body",
      returned.isCard && returned.text.startsWith(openerText.slice(0, 10)),
      `active="${returned.text}" opener="${openerText}"`,
    );
    await context.close();
  }

  // ---- Flow 4: Escape in the filter clears it and keeps focus in the field ----
  {
    const flow = { id: "filter-escape", steps: [], sequence: [] };
    flows.push(flow);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    const input = page.locator('input[type="search"]');
    await input.focus();
    await page.keyboard.type("kushner");
    await page.waitForTimeout(700);
    await record(page, flow, "filter typed");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const cleared = await page.evaluate(() => document.querySelector('input[type="search"]')?.value ?? "");
    const info = await record(page, flow, "Escape clears the filter");
    check(flow, "Escape clears the filter text", cleared === "", `value="${cleared}"`);
    check(flow, "focus stays in the filter", info.tag === "INPUT", `${info.tag} "${info.text}"`);
    await context.close();
  }

  // ---- Flow 5: disclosure summaries open and close from the keyboard ----
  {
    const flow = { id: "disclosures", steps: [], sequence: [] };
    flows.push(flow);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    const summary = page.locator("details.status-more > summary");
    await summary.focus();
    await record(page, flow, "Desk accounting summary focused");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const openState = await page.evaluate(() => document.querySelector("details.status-more")?.hasAttribute("open"));
    const openInfo = await record(page, flow, "Enter opens the disclosure");
    check(flow, "Enter opens the disclosure", openState === true, `open=${openState}`);
    check(flow, "focus stays on the summary", openInfo.tag === "SUMMARY", `${openInfo.tag} "${openInfo.text}"`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const closedState = await page.evaluate(() => document.querySelector("details.status-more")?.hasAttribute("open"));
    const closedInfo = await record(page, flow, "Enter closes the disclosure");
    check(flow, "Enter closes the disclosure", closedState === false, `open=${closedState}`);
    check(flow, "focus stays on the summary after closing", closedInfo.tag === "SUMMARY", closedInfo.tag);
    await context.close();
  }

  // ---- Flow 6: offline banner is reachable and Retry keeps focus ----
  {
    const flow = { id: "offline-retry", steps: [], sequence: [] };
    flows.push(flow);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await withoutGlobe(context);
    const page = await context.newPage();
    await page.route("**/api/events*", (route) => route.abort());
    await page.goto(`${BASE}/`, { waitUntil: "load" });
    await ready(page);
    await page.waitForSelector(".status-offline", { timeout: 40_000 });
    await page.unroute("**/api/events*");
    const retry = page.locator(".status-offline .retry");
    await retry.focus();
    const before = await record(page, flow, "Retry focused");
    check(flow, "offline Retry is reachable", before.tag === "BUTTON", `${before.tag} "${before.text}"`);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".status-offline", { state: "detached", timeout: 30_000 });
    await page.waitForTimeout(400);
    const after = await record(page, flow, "Enter retries and clears the banner");
    check(flow, "retry clears the banner", true, "banner detached");
    check(flow, "focus does not fall to body after retry", !after.body, `${after.tag} "${after.text}"`);
    await context.close();
  }
} finally {
  await browser.close();
}

const report = {
  base: BASE,
  generatedAt: new Date().toISOString(),
  flows: flows.map((flow) => ({
    id: flow.id,
    steps: flow.steps,
    sequence: flow.sequence,
    pass: flow.steps.every((step) => step.ok),
  })),
  checks,
  failures,
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`);

console.log(`keyboard: ${flows.length} flows, ${checks} checks, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

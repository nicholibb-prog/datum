/**
 * Scripted screen-reader announcement order.
 *
 *   node e2e/sr-order.mjs [base-url]
 *
 * A headless browser cannot hear a screen reader. This substitutes the part
 * that is mechanical: every text mutation inside a live region (`aria-live`
 * not `off`, `role="status"`, `role="alert"`, `role="log"`) is recorded in
 * order, with the region that produced it. The observer is installed with CDP
 * `Page.addScriptToEvaluateOnNewDocument`, so it runs at document start on
 * every navigation, before any app code can speak.
 *
 * Six flows: poll update, feed failure, offline, shell open, shell close,
 * triage done. For each one the report asserts:
 *   - one live region speaks at a time (no two regions within OVERLAP_MS),
 *   - no digit-only countdown/attempt text inside an alert,
 *   - no duplicate announcement (same text twice, same region twice),
 *   - the announced text equals the visible copy on screen.
 *
 * What this proves: which live region changed, in what order, with what text,
 * and that the text is the text a sighted reader sees. What it does NOT prove:
 * NVDA/VoiceOver's actual queueing, pronunciation, interruption of speech, or
 * what a real AT user perceives. That is the 10-minute human spot-check left
 * in `docs/E2E.md`; this file is the machine half of it.
 *
 * Writes e2e/artifacts/sr-order.json. Exits 1 on any failed assertion.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser, withoutGlobe } from "./lib/browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
function parseBase(argv) {
  const at = argv.indexOf("--base");
  if (at >= 0 && argv[at + 1]) return argv[at + 1];
  if (argv[2] && !argv[2].startsWith("-")) return argv[2];
  return process.env.DATUM_BASE ?? null;
}

const BASE = parseBase(process.argv);
if (!BASE) {
  console.error("sr-order: needs a running desk. Use --base http://127.0.0.1:<port> (run-all supplies one).");
  process.exit(2);
}
/** Optional filter: `node e2e/sr-order.mjs <base> <flow-id>`; a filtered run
 * writes `artifacts/sr-order-<flow-id>.json` so the full report is not clobbered. */
const ONLY = (() => {
  const at = process.argv.indexOf("--only");
  if (at >= 0 && process.argv[at + 1]) return process.argv[at + 1];
  const bare = process.argv.slice(2).filter((arg) => !arg.startsWith("-") && !arg.startsWith("http"));
  return bare[0] ?? process.env.SR_FLOW ?? null;
})();
const only = (id) => !ONLY || ONLY === id;
const OUT = resolve(HERE, ONLY ? `artifacts/sr-order-${ONLY}.json` : "artifacts/sr-order.json");

/** Two regions inside this window are treated as speaking at the same time. */
const OVERLAP_MS = 250;
const SETTLE_MS = 500;

/**
 * Runs in the page at document start. Keeps a log in `window.__sr`:
 *   events  every mutation inside a live region, in order
 *   reset() clear the log and re-seed "last text" from the current regions
 *   snapshot() current live regions with visibility + visible text
 */
const OBSERVER_SOURCE = `(() => {
  if (window.__sr) return;
  const SEL = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
  const last = new WeakMap();
  const events = [];
  const t0 = performance.now();
  const clean = (s) => String(s ?? "").replace(/\\s+/g, " ").trim();
  const textOf = (el) => clean(el.innerText !== undefined && el.innerText !== "" ? el.innerText : el.textContent);
  const pathOf = (el) => {
    if (!el || el.nodeType !== 1) return "?";
    if (el.id) return "#" + el.id;
    const cls = typeof el.className === "string" && el.className.trim()
      ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".")
      : "";
    return el.tagName.toLowerCase() + cls;
  };
  const isRegion = (el) => el instanceof Element && el.matches(SEL) && el.getAttribute("aria-live") !== "off";
  const regionFor = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return null;
    if (isRegion(el)) return el;
    const found = el.closest(SEL);
    return found && isRegion(found) ? found : null;
  };
  const record = (kind, el) => {
    if (!isRegion(el)) return;
    const text = textOf(el);
    const before = last.get(el) ?? "";
    if (kind === "text" && text === before) return;
    if (kind === "remove") {
      events.push({ t: Math.round(performance.now() - t0), kind, path: pathOf(el), role: el.getAttribute("role"), ariaLive: el.getAttribute("aria-live"), text: "", before });
      return;
    }
    if (text === before) return;
    last.set(el, text);
    // Visibility is captured at announcement time: the busy status is gone by
    // the time the result lands, so a later snapshot cannot judge it.
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    events.push({
      t: Math.round(performance.now() - t0),
      kind,
      path: pathOf(el),
      role: el.getAttribute("role"),
      ariaLive: el.getAttribute("aria-live"),
      text,
      before,
      visible: rect.width > 1 && rect.height > 1 && style.visibility !== "hidden" && style.display !== "none",
      ariaHidden: el.getAttribute("aria-hidden"),
      inBody: document.body.contains(el),
    });
  };
  const visit = (node, kind) => {
    const el = regionFor(node);
    if (el) record(kind, el);
    // A live region is usually inserted inside a wrapper (the offline notice
    // is a <p> that contains the alert <span>), so scan the added subtree too.
    if (node.nodeType === 1) {
      if (isRegion(node)) record(kind, node);
      for (const child of node.querySelectorAll(SEL)) record(kind, child);
    }
  };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "childList") {
        for (const n of m.addedNodes) visit(n, "add");
        for (const n of m.removedNodes) {
          const el = n.nodeType === 1 ? n : n.parentElement;
          if (el && isRegion(el)) record("remove", el);
        }
      } else if (m.type === "characterData") {
        visit(m.target, "text");
      } else if (m.type === "attributes") {
        record("attr", m.target);
      }
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["role", "aria-live", "aria-atomic"],
  });
  window.__sr = {
    events,
    reset() {
      events.length = 0;
      for (const el of document.querySelectorAll(SEL)) last.set(el, textOf(el));
    },
    snapshot() {
      return [...document.querySelectorAll(SEL)].map((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const srOnly = rect.width <= 1 || rect.height <= 1;
        return {
          path: pathOf(el),
          role: el.getAttribute("role"),
          ariaLive: el.getAttribute("aria-live"),
          text: textOf(el),
          visible: !srOnly && style.visibility !== "hidden" && style.display !== "none",
          ariaHidden: el.getAttribute("aria-hidden"),
          rect: { w: Math.round(rect.width), h: Math.round(rect.height) },
        };
      });
    },
  };
})();`;

let checks = 0;
let failures = 0;
const flows = [];

function check(flow, name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  flow.assertions.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${flow.id} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function ready(page) {
  await page.waitForSelector(".rail", { timeout: 30_000 });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(SETTLE_MS);
}

/** A speak is a mutation that put new, non-empty text into a live region. */
function speaks(events) {
  return events.filter((event) => event.kind !== "remove" && event.text !== "" && event.text !== event.before);
}

/**
 * Shared assertions for one flow. `expected` optionally names the one region
 * text the flow must produce; extra speaks are reported, not hidden.
 */
async function finishFlow(page, flow, { expectSilent = false, expectedText = null } = {}) {
  const snapshot = await page.evaluate(() => window.__sr.snapshot());
  const events = await page.evaluate(() => window.__sr.events.slice());
  const said = speaks(events);
  flow.events = events;
  flow.speaks = said;
  flow.regions = snapshot;

  if (expectSilent) {
    check(flow, "no live region speaks", said.length === 0, said.map((event) => `${event.path}: "${event.text}"`).join(" | ") || "0 mutations");
  } else {
    check(flow, "at least one live region speaks", said.length > 0, `${said.length} announcement(s)`);
  }

  // One region at a time: no two different regions inside the overlap window.
  let overlaps = 0;
  for (let i = 0; i < said.length; i += 1) {
    for (let j = i + 1; j < said.length; j += 1) {
      if (said[i].path !== said[j].path && Math.abs(said[i].t - said[j].t) <= OVERLAP_MS) overlaps += 1;
    }
  }
  check(flow, "one live region speaks at a time", overlaps === 0, `${overlaps} overlapping pair(s) within ${OVERLAP_MS} ms`);

  // No duplicate announcement: the same words twice, or the same region twice
  // with the same text, in one flow.
  const seenText = new Map();
  let duplicates = 0;
  for (const event of said) {
    const key = `${event.path}|${event.text}`;
    if (seenText.has(key)) duplicates += 1;
    seenText.set(key, true);
  }
  const textCounts = new Map();
  for (const event of said) textCounts.set(event.text, (textCounts.get(event.text) ?? 0) + 1);
  for (const count of textCounts.values()) if (count > 1) duplicates += 1;
  check(flow, "no duplicate announcement", duplicates === 0, `${duplicates} duplicate(s)`);

  // Announced text must be the visible copy. The observer recorded the region's
  // own rendered text and its visibility at announcement time; here that is
  // checked, plus (for regions still on screen) that the same words are in the
  // page's visible text right now.
  const bodyText = await page.evaluate(() => String(document.body.innerText ?? "").replace(/\s+/g, " ").trim());
  const onScreenNow = new Set(snapshot.map((region) => region.path));
  const missing = [];
  const hidden = [];
  for (const event of said) {
    // A transient announcement (the busy status) is gone by now; its visibility
    // was recorded when it spoke, so only still-present regions are re-checked.
    // Likewise a region that has since said something newer: only its last words
    // can still be on screen.
    const latest = said.findLast((other) => other.path === event.path) === event;
    if (latest && onScreenNow.has(event.path) && !bodyText.includes(event.text)) missing.push(event.path);
    if (!event.visible || event.ariaHidden === "true") hidden.push(event.path);
  }
  check(
    flow,
    "announced text matches the visible copy",
    missing.length === 0 && hidden.length === 0,
    missing.length || hidden.length ? `not visible: ${[...new Set([...missing, ...hidden])].join(", ")}` : `${said.length}/${said.length} announced text is on screen`,
  );

  // Alerts carry no ticking number: a countdown re-announced every second is
  // the bug this flow exists to catch.
  const alertSpeaks = said.filter((event) => event.role === "alert" || event.ariaLive === "assertive");
  const ticking = alertSpeaks.filter((event) => /retrying in|attempt \d|\b\d+\s*s\b/i.test(event.text));
  check(flow, "no countdown or attempt number inside an alert", ticking.length === 0, alertSpeaks.length ? `${alertSpeaks.length} alert(s), ${ticking.length} ticking` : "no alert in this flow");

  if (expectedText) {
    const found = said.find((event) => event.text === expectedText);
    check(flow, "announcement is the expected copy", Boolean(found), found ? found.text : `saw ${said.map((event) => `"${event.text}"`).join(" | ") || "nothing"}`);
  }

  flow.pass = flow.assertions.every((assertion) => assertion.ok);
}

async function openFlow(browser, id, trigger) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await withoutGlobe(context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: OBSERVER_SOURCE });
  const flow = { id, trigger, assertions: [], events: [], speaks: [], regions: [], focus: null, pass: false };
  flows.push(flow);
  return { context, page, flow };
}

async function focusInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return { tag: "NONE", body: true, inNest: false, isCard: false, text: "" };
    return {
      tag: el.tagName,
      id: el.id || null,
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
      body: el === document.body,
      inNest: Boolean(el.closest(".nest")),
      isCard: el.classList.contains("card"),
    };
  });
}

const launched = await launchBrowser({ log: false });
const browser = launched.browser;

try {
  // ---- 1. Poll update: a healthy poll must be silent ----------------------
  if (only("poll-update")) {
    const { context, page, flow } = await openFlow(browser, "poll-update", "one settled poll of /api/events after first paint");
    try {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      const polls = [];
      page.on("response", (response) => {
        if (response.url().includes("/api/events")) polls.push(response.status());
      });
      await page.evaluate(() => window.__sr.reset());
      await page.waitForTimeout(17_000); // settled poll interval is 15 s
      flow.polls = polls;
      check(flow, "the poll loop ran", polls.length > 0, `statuses ${polls.join(",") || "none"}`);
      await finishFlow(page, flow, { expectSilent: true });
    } finally {
      await context.close();
    }
  }

  // ---- 2. Feed failure: partial snapshot arrives on the poll --------------
  if (only("feed-failure")) {
    const { context, page, flow } = await openFlow(browser, "feed-failure", "poll returns a partial snapshot (one listed source failed)");
    try {
      // Polls before the flip are healthy, so the page settles online; the
      // first poll after the flip answers partial. That is the real flow: a
      // failure arriving on a poll, not a failure baked into first paint. The
      // flip is set after the observer reset, because React's dev double-mount
      // fires two polls before the page is even "ready".
      let servePartial = false;
      await page.route("**/api/events*", async (route) => {
        // Identity encoding: the desk gzips /api/events, and a raw gzip body
        // cannot be edited and re-served.
        const response = await route.fetch({ headers: { ...route.request().headers(), "accept-encoding": "identity" } });
        if (response.status() === 304) {
          await route.fulfill({ status: 304, body: "" });
          return;
        }
        const body = await response.json();
        if (servePartial) {
          body.partial = true;
          body.stale = false;
          if (body.feeds?.length) {
            body.feeds[0].ok = false;
            body.feeds[0].error = "timed out";
          }
        }
        // No ETag on purpose: the second poll must fetch a body, not a 304.
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      });
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      await page.evaluate(() => window.__sr.reset());
      servePartial = true;
      await page.waitForFunction(() => document.querySelector('.rail .empty[role="status"]'), null, { timeout: 30_000 });
      await page.waitForTimeout(SETTLE_MS);
      const visible = await page.evaluate(() => {
        const el = document.querySelector('.rail .empty[role="status"]');
        return el ? el.textContent.replace(/\s+/g, " ").trim() : null;
      });
      flow.visibleRailLine = visible;
      check(flow, "the rail shows the partial-feed line", Boolean(visible?.startsWith("Partial feed:")), visible ?? "missing");
      await finishFlow(page, flow);
      check(flow, "the partial-feed sentence is announced", flow.speaks.some((event) => event.text.startsWith("Partial feed:")), flow.speaks.map((event) => `"${event.text}"`).join(" | "));
    } finally {
      await context.close();
    }
  }

  // ---- 3. Offline: one stable alert, countdown outside the live region ----
  if (only("offline")) {
    const { context, page, flow } = await openFlow(browser, "offline", "three aborted /api/events polls turn the offline banner on");
    try {
      await page.route("**/api/events*", (route) => route.abort());
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      await page.evaluate(() => window.__sr.reset());
      await page.waitForSelector(".status-offline", { timeout: 45_000 });
      await page.waitForTimeout(SETTLE_MS);
      const first = await page.evaluate(() => document.querySelector('.status-offline [role="alert"]')?.textContent ?? "");
      // Three seconds of countdown ticks must not touch the alert text.
      await page.waitForTimeout(3_200);
      const later = await page.evaluate(() => document.querySelector('.status-offline [role="alert"]')?.textContent ?? "");
      const countdown = await page.evaluate(() => {
        const alert = document.querySelector('.status-offline [role="alert"]');
        return alert?.nextElementSibling?.textContent ?? "";
      });
      flow.alertText = { first, later, countdown };
      check(flow, "the alert text is stable across countdown ticks", first === later && first.length > 0, `"${first}" -> "${later}"`);
      check(flow, "the countdown is outside the alert region", !/retrying/i.test(first) && /retrying/i.test(countdown), `countdown "${countdown}"`);
      await finishFlow(page, flow, { expectedText: "Offline — the desk cannot get a fresh snapshot." });
      const alertSpeaks = flow.speaks.filter((event) => event.role === "alert");
      check(flow, "exactly one alert announcement", alertSpeaks.length === 1, `${alertSpeaks.length} alert mutation(s)`);
    } finally {
      await context.close();
    }
  }

  // ---- 4/5. Shell open and close: focus, not a live region ----------------
  if (only("shell-open-close")) {
    const { context, page, flow } = await openFlow(browser, "shell-open-close", "Enter on the first rail card opens the shell; Escape closes it");
    try {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      const card = page.locator(".card").first();
      const openerText = ((await card.textContent()) ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
      await card.focus();
      await page.evaluate(() => window.__sr.reset());
      await page.keyboard.press("Enter");
      await page.waitForSelector("section.doll", { timeout: 15_000 });
      await page.waitForTimeout(SETTLE_MS);
      const opened = await focusInfo(page);
      flow.focus = { opened };
      const dialog = await page.evaluate(() => {
        const el = document.querySelector(".nest[role=dialog]");
        return el ? { role: el.getAttribute("role"), modal: el.getAttribute("aria-modal"), label: el.getAttribute("aria-label") } : null;
      });
      flow.dialog = dialog;
      check(flow, "the shell is a labelled modal dialog", dialog?.role === "dialog" && dialog?.modal === "true" && Boolean(dialog?.label), JSON.stringify(dialog));
      check(flow, "focus moves into the shell", opened.inNest, `${opened.tag} "${opened.text}"`);
      await finishFlow(page, flow, { expectSilent: true });

      // Close: one Escape pops exactly one level, then unwind the rest.
      const before = await page.locator("section.doll").count();
      await page.evaluate(() => window.__sr.reset());
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      const afterOne = await page.locator("section.doll").count();
      flow.levels = { before, afterOne };
      check(flow, "one Escape closes exactly one level", afterOne === before - 1, `${before} -> ${afterOne}`);
      for (let guard = 0; guard < 8 && (await page.locator("section.doll").count()) > 0; guard += 1) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(350);
      }
      await page.waitForTimeout(SETTLE_MS);
      const closed = await focusInfo(page);
      flow.focus.closed = closed;
      check(flow, "focus returns to the opening card", closed.isCard && closed.text.startsWith(openerText.slice(0, 10)), `active "${closed.text}" opener "${openerText}"`);
      check(flow, "focus does not fall to body", !closed.body, closed.tag);
      await finishFlow(page, flow, { expectSilent: true });
    } finally {
      await context.close();
    }
  }

  // ---- 6. Triage done: busy status, then one final announcement -----------
  if (only("triage-done")) {
    const { context, page, flow } = await openFlow(browser, "triage-done", "Summarize on this machine completes (or fails) in the shell");
    try {
      await page.goto(`${BASE}/`, { waitUntil: "load" });
      await ready(page);
      await page.locator(".card").first().click();
      await page.waitForSelector("section.doll", { timeout: 15_000 });
      const button = page.getByRole("button", { name: /Summarize on this machine/i }).first();
      await button.waitFor({ timeout: 10_000 });
      await page.evaluate(() => window.__sr.reset());
      await button.click();
      // The busy status appears first; the result lands in the polite region.
      await page.waitForFunction(() => document.querySelector(".doll.glass [aria-live]")?.textContent?.trim(), null, { timeout: 30_000 }).catch(() => null);
      await page.waitForTimeout(1_000);
      const visible = await page.evaluate(() => {
        const live = document.querySelector(".doll.glass [aria-live]");
        return live ? live.textContent.replace(/\s+/g, " ").trim() : "";
      });
      flow.visibleResult = visible;
      check(flow, "the triage result is on screen", visible.length > 0, visible.slice(0, 120));
      await finishFlow(page, flow);
      const final = flow.speaks[flow.speaks.length - 1];
      check(flow, "the last announcement is the visible result", Boolean(final && visible.includes(final.text)), final ? `"${final.text}"` : "no speak");
      const busy = flow.speaks.find((event) => /Asking Ollama/i.test(event.text));
      check(flow, "the busy status speaks before the result", Boolean(busy && final && busy.t <= final.t), busy ? `busy t=${busy.t} result t=${final?.t}` : "busy status not announced");
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const summary = {
  flows: flows.length,
  pass: flows.filter((flow) => flow.pass).length,
  speaks: flows.reduce((sum, flow) => sum + flow.speaks.length, 0),
  checks,
  failures,
};
const report = {
  base: BASE,
  generatedAt: new Date().toISOString(),
  method: "CDP Page.addScriptToEvaluateOnNewDocument MutationObserver on document (subtree, childList, characterData, role/aria-live/aria-atomic attributes)",
  overlapWindowMs: OVERLAP_MS,
  proves:
    "which live region mutated, in what order, with what text; that the text equals the visible copy; that no two regions spoke within 250 ms; that no alert carries the ticking countdown; that shell open/close is announced by focus, not a live region.",
  doesNotProve:
    "NVDA/VoiceOver queueing, interruption, pronunciation, or what a real AT user hears. That remains the 10-minute human spot-check in docs/E2E.md.",
  summary,
  // Top-level mirrors so a gate can read one field without knowing the shape.
  pass: summary.failures === 0 && summary.pass === summary.flows,
  failures: summary.failures,
  checks: summary.checks,
  flows,
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`);

console.log(`sr-order: ${summary.pass}/${summary.flows} flows pass, ${summary.speaks} announcements, ${checks} checks, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

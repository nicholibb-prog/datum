/**
 * Item 103: the desk's state lived only in memory, so nothing proved that a
 * reload kept the desk/filter/nest, or that Back closed a shell instead of
 * unloading the page. This drives a real browser against a running desk.
 *
 *   npm run test:e2e -- http://127.0.0.1:43123
 *   npm run test:e2e:all                 # starts its own server, runs this
 *
 * The desk must already be up unless run-all.mjs started it. `--base <url>` and
 * a bare positional URL are both accepted; DATUM_BASE is the fallback. Exit
 * code 1 on any failed check, and every check prints what it saw.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, withoutGlobe } from "./lib/browser.mjs";

function argBase(argv) {
  const flag = argv.findIndex((arg) => arg === "--base" || arg.startsWith("--base="));
  if (flag !== -1) return argv[flag].includes("=") ? argv[flag].slice("--base=".length) : argv[flag + 1];
  return argv.find((arg) => /^https?:\/\//.test(arg)) ?? process.env.DATUM_BASE ?? "http://127.0.0.1:43123";
}

const BASE = argBase(process.argv.slice(2));
const ARTIFACTS = process.env.DATUM_E2E_ARTIFACTS ?? "";
const results = [];
let failures = 0;

function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const launched = await launchBrowser();
const browser = launched.browser;


try {
  // Rows, shells and links work the same with or without the sphere; webgl.mjs
  // and axe.mjs cover the desk with it.
  const context = await withoutGlobe(await browser.newContext({ viewport: { width: 1280, height: 800 } }));
  const page = await context.newPage();

  // 1. A card opens a nest, and the nest goes into the hash.
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(800);
  await page.locator(".card").first().click();
  await page.waitForTimeout(600);
  const opened = await page.evaluate(() => ({
    hash: location.hash,
    dolls: document.querySelectorAll("section.doll").length,
  }));
  check("clicking a card opens a shell", opened.dolls > 0, `${opened.dolls} dolls`);
  check("the open nest is in the hash", opened.hash.startsWith("#nest="), opened.hash.slice(0, 48));

  // 1b. A headline a model has sorted says so, and its page gives the reason.
  const sorted = await context.newPage();
  await sorted.goto(`${BASE}/`, { waitUntil: "load" });
  await sorted.waitForSelector(".card-verdict", { timeout: 30_000 }).catch(() => undefined);
  const labels = await sorted.locator(".card-verdict").allTextContents();
  check("sorted rows show the label and who gave it", labels.includes("Claude: Major") && labels.includes("Local model: Routine"), labels.join(", "));
  await sorted.locator(".card", { hasText: "Claude: Major" }).first().click();
  const sentence = sorted.getByText(/^Claude: Major\. Reason given: /);
  await sentence.waitFor({ timeout: 5_000 }).catch(() => undefined);
  check("the item's page gives the model's reason", (await sentence.count()) === 1, (await sentence.count()) ? await sentence.first().textContent() : "not shown");
  await sorted.close();

  // 1c. The one-line answer the alert script and the Jev Command Center read.
  const light = await (await fetch(`${BASE}/api/status`)).json();
  check("the status route answers with a light and a reason", ["green", "amber", "red"].includes(light.status) && light.reason.length > 10, `${light.status}: ${light.reason}`);

  // 2. Reload restores the same nest.
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(1200);
  const restored = await page.evaluate(() => ({
    hash: location.hash,
    dolls: document.querySelectorAll("section.doll").length,
  }));
  check("a reload restores the nest", restored.dolls > 0, `${restored.dolls} dolls`);
  check("the restored hash is unchanged", restored.hash === opened.hash, restored.hash.slice(0, 48));

  // 3. Back closes the shell and keeps the desk on screen.
  await page.goBack({ waitUntil: "commit" }).catch(() => undefined);
  await page.waitForTimeout(900);
  const backed = await page.evaluate(() => ({
    hash: location.hash,
    dolls: document.querySelectorAll("section.doll").length,
    cards: document.querySelectorAll(".card").length,
  }));
  check("Back closes the shell", backed.dolls === 0, `${backed.dolls} dolls`);
  check("Back returns to the bare desk, not a blank page", backed.cards > 0, `${backed.cards} cards`);

  // 4. Desk and filter live in the search string. "kharkiv" is in the seed
  // fixture; "drone" is not a title word (it is only a must-see regex), so the
  // old expectation of rows for it was a fixture mistake, not a product bug.
  await page.goto(`${BASE}/?desk=ukraine_russia&q=kharkiv&must=1`, { waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(1000);
  const filtered = await page.evaluate(() => ({
    search: location.search,
    input: document.querySelector('input[type="search"]')?.value ?? "",
    must: document.querySelector('.toolbar [aria-pressed="true"]')?.textContent?.trim() ?? "",
    cards: document.querySelectorAll(".card").length,
    // Only the rows on screen: a mounted-but-hidden row must not satisfy a
    // check about what the filter shows.
    titles: [...document.querySelectorAll(".cards li:not([hidden]) .card")].map((card) => card.textContent ?? "").join(" "),
  }));
  check("a shared URL restores the filter text", filtered.input === "kharkiv", JSON.stringify(filtered.input));
  check("a shared URL restores the must-see toggle", filtered.must.startsWith("Must see"), filtered.must);
  check("the filtered desk still renders rows", filtered.cards > 0, `${filtered.cards} cards`);
  check(
    "the filtered rows match the filter",
    filtered.cards > 0 && /kharkiv/i.test(filtered.titles) && !/kushner|taiwan|nvidia/i.test(filtered.titles),
    `${filtered.cards} cards`,
  );
  const deskPressed = await page.evaluate(() => document.querySelector(".desks [aria-pressed='true']")?.textContent?.trim() ?? "");
  check("a shared URL restores the desk chip", deskPressed.includes("Ukraine"), deskPressed);

  // 4b. A filter that matches nothing says so instead of rendering a blank rail.
  await page.goto(`${BASE}/?desk=ukraine_russia&q=drone`, { waitUntil: "load" });
  await page.waitForSelector(".card, .empty", { timeout: 30_000 });
  await page.waitForTimeout(900);
  const empty = await page.evaluate(() => ({
    // G15: the rail keeps its rows mounted and hides the ones the filter
    // excludes with the `hidden` attribute, so the count that matters is the
    // rows a reader can see (and a screen reader can reach).
    cards: document.querySelectorAll(".cards li:not([hidden]) .card").length,
    reason: document.querySelector(".empty")?.textContent?.trim() ?? "",
  }));
  check(
    "a filter with no matches explains the empty rail",
    empty.cards === 0 && /zero rows match/i.test(empty.reason),
    `${empty.cards} cards · "${empty.reason.slice(0, 60)}"`,
  );

  // 5. Writing a filter updates the URL, so a copy of the address is a view.
  await page.fill('input[type="search"]', "ceasefire");
  await page.waitForTimeout(900);
  const typed = await page.evaluate(() => location.search);
  check("typing puts the filter in the URL", typed.includes("q=ceasefire"), typed);

  // 6. A stale hash does not open an empty record or throw.
  await page.goto(`${BASE}/#nest=%5B%7B%22kind%22%3A%22event%22%2C%22id%22%3A%22gone%22%7D%5D`, { waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(1000);
  const stale = await page.evaluate(() => ({
    dolls: document.querySelectorAll("section.doll").length,
    cards: document.querySelectorAll(".card").length,
  }));
  check("a dead nest id is dropped, not rendered empty", stale.dolls === 0 && stale.cards > 0, JSON.stringify(stale));

  // 7. W09b: closing the last shell hands focus back to the row that opened it,
  // not to <body>. Keyboard path: focus the card, Enter to open, Escape to unwind.
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(1000);
  const openerCard = page.locator(".card").first();
  const openerText = ((await openerCard.textContent()) ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
  await openerCard.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  let escaped = 0;
  while ((await page.locator("section.doll").count()) > 0 && escaped < 8) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(350);
    escaped += 1;
  }
  const focusReturn = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { tag: "BODY", card: false, text: "" };
    return {
      tag: el.tagName,
      card: el.classList.contains("card"),
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 20),
    };
  });
  check(
    "closing the last shell returns focus to the opening row",
    focusReturn.card && focusReturn.text === openerText,
    `active=${focusReturn.tag} "${focusReturn.text}" opener="${openerText}" escapes=${escaped}`,
  );

  // 8. No half-built text reaches the reader.
  const copy = await page.evaluate(() => document.body.innerText);
  check("no undefined or NaN in the page text", !/\b(undefined|NaN)\b/.test(copy));

  // 9. Without WebGL the desk says so, and the country list still opens a shell.
  const note = (await page.locator(".globe-fallback .globe-note").first().textContent()) ?? "";
  check("a browser without WebGL gets a plain explanation", /no WebGL/.test(note), note.slice(0, 60));
  await page.locator(".fallback-countries button").first().click();
  await page.waitForSelector("section.doll", { timeout: 15_000 });
  check("the country list opens a shell without the globe", (await page.locator("section.doll").count()) > 0);

  if (ARTIFACTS) {
    mkdirSync(ARTIFACTS, { recursive: true });
    await page.screenshot({ path: join(ARTIFACTS, "nest-final.png"), fullPage: true }).catch(() => undefined);
  }
  await context.close();
} catch (error) {
  // A thrown step is a failed check too: say so and keep the screenshot.
  if (ARTIFACTS) {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, "nest-error.txt"), `${error?.stack ?? error}\n`);
  }
  throw error;
} finally {
  await browser.close();
}

if (ARTIFACTS) {
  writeFileSync(
    join(ARTIFACTS, "nest.json"),
    `${JSON.stringify({ base: BASE, browser: `${launched.label} ${launched.version}`, results, failures }, null, 2)}\n`,
  );
}

console.log(failures === 0 ? "e2e: all checks passed" : `e2e: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);

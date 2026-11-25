/**
 * Item 103: the desk's state lived only in memory, so nothing proved that a
 * reload kept the desk/filter/nest, or that Back closed a shell instead of
 * unloading the page. This drives a real browser against a running desk.
 *
 *   npm run test:e2e -- http://127.0.0.1:43123
 *
 * The desk must already be up (ops/datum-supervise.sh). Exit code 1 on any
 * failed check, and every check prints what it saw.
 */
import { chromium } from "playwright";

const BASE = process.argv[2] ?? process.env.DATUM_BASE ?? "http://127.0.0.1:43123";
let failures = 0;

function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const browser = await chromium.launch();

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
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

  // 4. Desk and filter live in the search string.
  await page.goto(`${BASE}/?desk=ukraine_russia&q=drone&must=1`, { waitUntil: "load" });
  await page.waitForSelector(".card", { timeout: 30_000 });
  await page.waitForTimeout(1000);
  const filtered = await page.evaluate(() => ({
    search: location.search,
    input: document.querySelector('input[type="search"]')?.value ?? "",
    must: document.querySelector('.toolbar [aria-pressed="true"]')?.textContent?.trim() ?? "",
    cards: document.querySelectorAll(".card").length,
  }));
  check("a shared URL restores the filter text", filtered.input === "drone", JSON.stringify(filtered.input));
  check("a shared URL restores the must-see toggle", filtered.must.startsWith("Must see"), filtered.must);
  check("the filtered desk still renders rows", filtered.cards > 0, `${filtered.cards} cards`);
  const deskPressed = await page.evaluate(() => document.querySelector(".desks [aria-pressed='true']")?.textContent?.trim() ?? "");
  check("a shared URL restores the desk chip", deskPressed.includes("Ukraine"), deskPressed);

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

  await context.close();
} finally {
  await browser.close();
}

console.log(failures === 0 ? "e2e: all checks passed" : `e2e: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);

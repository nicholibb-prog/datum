# Gaps to an 8

Baseline is the imported `84482572` tree (review scores in parentheses). A score reaches 8 only with code evidence plus a live or clearly labeled synthetic run. Line numbers are the imported tree.

The no-data bug on a fresh `npm start` is four stacked gaps, not a blank stylesheet:

1. `src/lib/assemble.ts:268-287` drops a headline that is only a fatality or other material hit unless a two-keyword desk also matches. A normal world-feed day can therefore produce zero cards while every feed answered.
2. `src/components/dashboard.tsx:70-74` waits 15 seconds before the first `GET /api/events`. The server snapshot is the only thing on screen until then.
3. `src/lib/cache.ts:382-389` races the first flight against 25 seconds. Forty-one hosts often outlast that, so the first payload is empty (`stale: true`, no rows).
4. The poll timer calls `unref()` at `src/lib/cache.ts:377` (the same call is `src/lib/cache.ts:331` on the pre-import checkout). Jack on the ProArt: the cache stays cold until the first HTTP hit because nothing calls `warmDesk()` until a request, and the unref'd timer does not keep a process alive by itself. The imported `instrumentation.ts` also returned immediately unless `NEXT_RUNTIME === "nodejs"`. `next start` invokes `register()` from server `prepare()` without always setting that variable, so the boot hook no-oped and the poller waited for `/` or `/api/events`. The timer stays unref'd so exit stays clean. The fix is to start `warmDesk("boot")` from `register()` whenever the runtime is not edge and this is not the production build, including when `NEXT_RUNTIME` is unset. A DeepSeek patch proposed the same hook but kept the `NEXT_RUNTIME === "nodejs"` guard, which is the skip. Session-key setup must not run before the warm, or a file error skips the poller.

## A1 — true-scale globe (7)

`src/components/globe-view.tsx:99-101` only sets `pointOfView`. Nothing sets `autoRotate`, and this tree was never shown running. Move to 8: spin the sphere unless `prefers-reduced-motion` is set, keep Natural Earth 110m on the WGS84 sphere with Antarctica and no tile URL, and screenshot a running globe with country highlights from titles.

## A2 — ~100 verified updates/day (5)

Feeds are real (`src/lib/feeds.ts`) and the cap is 100 (`assemble.ts:297`), but the keep rule throws away material titles and the boot path returns before those fetches land. Wires are Flipboard (AP) and Google News (Reuters), not the publishers' own files. Move to 8: keep a material title or a desk match (still drop soft news), poll immediately, wait for the first flight long enough that `/api/events` has rows within a few minutes of `npm start`, and record the live political count. One hundred is a cap, not a number we invent. `DATUM_SEED=1` is a labeled fixture, off by default, and is not the live proof.

Every wired source, and what a live row means:

- RSS/Atom: AP (Flipboard), Reuters (Google News `site:reuters.com/world`), BBC world/Africa/Middle East, Euronews, Politico Europe, Moscow Times, Ukrinform, Ukrainska Pravda, Arab News, Middle East Eye, Al-Monitor, Jerusalem Post, Africanews, Balkan Insight, Le Monde, CGTN, Al Jazeera, France 24 (five sections), Deutsche Welle, Guardian, NPR, Japan Times, TASS, Anadolu. A row is a parsed title, link, and time that then survives the desk or material keep.
- Official, slower: UN News, IAEA, Taiwan MOFA (6 hours), Department of War, US travel advisories (Level 4, 72 hours), UK FCDO, Federal Register OFAC, Federal Register BIS.
- Physical, off until opened: USGS M4.5+, USGS significant, GDACS.
- Places, not headlines: GDELT 15-minute export, city token must appear in the title.

## A3 — live rail, no reload (7)

Server `setInterval` is 60 seconds (`cache.ts:373-379`) and the client interval is 15 seconds, but the first client pull is skipped. Move to 8: call the pull immediately, then every 5 seconds while `phase` is `fetching` and every 15 seconds after that, and show rows changing the rail without a navigation.

## A4 — liquid glass (7)

`.glass` in `src/app/globals.css:261-266` is real blur on the rail and the top shell only. Move to 8: leave that boundary (no `backdrop-filter` on a canvas ancestor) and show the glass rail in the running screenshot.

## A5 — three-deep nests (7)

`dashboard.tsx:116-122` stacks region, country, and event. Escape and “Close shell” pop one (`nest.tsx:41-66`). Depth and source records go further. Move to 8: click a live card and screenshot three shells with the close control visible.

## A6 — must-see depth for Turkey, Kushner, Taiwan, Nvidia (5)

Those four are desks (`src/lib/desks.ts:73-135`). The seal gate uses only `reasonsFromTitle` (`assemble.ts:225-234`), so a desk hit alone never turns the badge on. Nvidia seals in tests only because the fixture also matches an export-control regex. Depth is a 7-day peer count (`src/lib/depth.ts:59-61`) with no factual brief. Move to 8: add a `named_desk` reason for those four ids, still require an official source, two listed domains, or a dataset alert, keep the 7-day window, and show a count of peers, countries, desks, and the date span on the depth shell. Tests cover each name. A single blog still does not seal.

## A7 — facts only (6)

No tone score and no “confirmed”. Two misses: `assemble.ts:186-187` copies the publisher country onto `countryIso3` when the title names none, and `nest.tsx:225` plus `dashboard.tsx:264` print `sources.length` as “Reported by N outlets”. `places.ts:28` assigns Nagorno-Karabakh to Azerbaijan; Kashmir, Jerusalem, and the South China Sea are not assigned, which is what the spec asked. Move to 8: highlight only a country the title or a place-pin named; anchor an official notice for the seal with `officialAnchor` instead of painting the publisher; count distinct listed outlets in the corroboration sentence.

## A8 — sources (6)

Forty-one feeds, six classes, state outlets kept and labeled. Both wires are indirect, `language` is hard-coded `en`, and `afp.com` is allow-listed with no AFP feed. Move to 8: show live rows from several classes (wire, broadcaster, press, state, official, or dataset) in one `/api/events` payload, with failures named. Do not pretend Flipboard is AP's own wire.

## A9 — tokens (8)

Already 8. Refresh stays at 0 model calls. Optional Okkin stays off that path. Keep the math: 0 tokens per rail update. A hand summarize of 100 titles is still an unlabeled-until-run guess of about 16,000 local tokens, not a bill.

## A10 — cheap 24/7 (7)

`ops/datum.service` has `Restart=always` and `127.0.0.1`. Backoff is 30s to 1h on 429/403 (`src/lib/host-backoff.ts`). `beginHostFetch` does not mark a host busy, so GDELT `startBackfill` (`cache.ts:226-244`) can overlap the next minute's fetch of the same host. The timer is `unref`'d and that stays, so process exit is clean. Move to 8: start `warmDesk("boot")` from `instrumentation.register` even when `NEXT_RUNTIME` is unset, claim a host for the whole request and release it in `finally`, keep `Restart=always`, and never bind `0.0.0.0`.

## A11 — security (5)

Loopback-by-default, HMAC cookie, CSP, and `rel=noopener` are real. `resolveBindHost` still returns `0.0.0.0` when `DASH_TOKEN` and `BIND_HOST` are both set (`src/lib/bind-host.test.ts:18`). Repo visibility of `84482572` was not provable. `src/lib/secret.ts` was omitted from the zip and is not in this import. CSP still allows `'unsafe-inline'` because Next needs it. Dev audit reported critical issues in `vitest` and `tinypool` only. Move to 8: always bind `127.0.0.1`, reject `0.0.0.0` in the resolver and in tests, keep the token gate, do not commit a secret, and do not print signing keys. Private-hosting status of the git remote stays outside what this tree can prove.

## A12 — Okkin (7)

`src/lib/okkin.ts` and `OKKIN-RUNBOOK.md` talk only to `127.0.0.1`. Nothing in the desk can ask for a summary, so the path is a script the UI never calls. Move to 8: a button on the record, `POST /api/summarize`, the same loopback guard, a visible error when Ollama is down, and a runbook paragraph. Refresh still does not call a model.

## A13 — phone (5)

`globals.css` stacks the layout under 900px and buttons use `min-h-11`. A second review scored this 5 because there was no 390×844 screenshot. Move to 8: an explicit `max-width: 430px` rule for `.rail` and `.nest`, and a real 390×844 screenshot of the running desk.

## A14 note from the second review

That review's `npm test` died with `ERR_REQUIRE_ESM` (vitest 3 loading vite 7). This tree's `npm test` is vitest against its own runner, with no vite 7 dependency. It has to print a passing test count, including the new boot, unref, seal, and empty-state tests.

## ORIGIN-SHA

`ORIGIN-SHA.txt` in the zip said `c24b5d9548b66b469ee976af4de0bd009fdb2447`. The review target was `84482572e1c29b93a47a64aeee1a4d490f3bdc0b`. Those are not the same commit, and `git cat-file` could not see `84482572` here. The file now says that outright instead of carrying the wrong sha.

## A14 — install, build, tests (9)

`npm test` was 30/30 and `next build` compiled. Move to stay at 8 or better: new tests for every fix above, `npm test` green, and `next build` still compiles.

## Top 3 fixes

1. Keep material headlines, and stop painting a publisher country the title did not name.
2. Pull `/api/events` as soon as the page loads. Start `warmDesk("boot")` from server prepare even when `NEXT_RUNTIME` is unset, and leave the minute timer unref'd. Hold the first snapshot until the flight has rows or has finished. Say why a panel is empty: still fetching (name the pending feeds), a named feed failed, or zero matches.
3. One in-flight request per host, and let Turkey, Kushner, Taiwan, and Nvidia seal when the source gate and the 7-day depth count pass.

## Empty and error copy

A panel with no rows must say which of these is true: the desk is fetching (with feed names), a feed failed (with its name and status), or headlines arrived and zero matched the desk, the material rules, or the on-screen filter. No silent blank. The page error boundary and the loading line stay.

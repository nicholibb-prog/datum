# Datum geo-8plus — READY (T2302, Nov 10)

Live head: 792d89ab. Work done in this directory (copy of /home/oc/datum). Nothing committed.
Loopback only. No secrets read, none invented.

## Status: NOT fully verified by me — Jack must run the build/test/smoke

My session had **no shell tool available**: only file read/write/search. So I could not run
`npm test`, `npm run build`, `ops/datum-smoke.sh`, `ss -ltnp`, or take screenshots.
Everything below is written but **unverified**. Please run before install:

```
cd /home/oc/t2302/geo/datum
chmod +x ops/datum-user.sh ops/datum-smoke.sh
npm test                      # expect previous count + 9 new tests (below)
npm run build
ops/datum-smoke.sh            # port 43199 only; prints PASS-ISS-056
```

Do **not** run `ops/datum-smoke.sh` with no argument against the live port; it defaults to 43199
and refuses nothing else, so keep the default. The live 43123 service was not touched.

## What was wrong with the globe

The globe was painting, but a small sphere. `globe-view.tsx` set the start view to
`altitude: 2.45` on a unit sphere — at that camera distance the sphere's on-screen diameter is
roughly 1/2.45 of the viewport, i.e. ~190 px in a ~400 px-tall panel. That is exactly the marble in
Jack's 5:45 PM shot. It was not WebGL, a JS error, or a missing asset. On top of that the slot
had a 640 px fallback that was never re-measured on first mount (no initial measure, only
ResizeObserver), there was no zoom limit (so scroll could push past the close-up limit), and
touch/zoom was not enabled on the slot. Fix: true-scale framing (`GLOBE_ALTITUDE = 1.16`, sphere
fills the slot short side, 1:1 — no Mercator / plate carrée), clamped zoom 1.02–3.2, initial
measure + rAF re-measure + `overflow: hidden; touch-action: none`, higher min size (200 px so a
portrait phone slot is not padded to 280 and clipped), click caption says "click to nest", and
drag stops auto-rotate. Two new pure helpers (`globeView`, `clampAltitude`, `globeProxySize`)
carry unit tests.

**Screenshots:** not taken (no browser in my session). Jack: 1280×800 and 390×844, after install.

## Changes

- `src/components/globe-view.tsx` — true-scale start altitude, zoom + touch, first-paint measure,
  caption, drag stops auto-rotate.
- `src/lib/globe-motion.ts` — `GLOBE_ALTITUDE`, min/max, `globeView`, `clampAltitude`, `globeProxySize`.
- `src/app/globals.css` — `.globe-slot` full box, `touch-action: none`, canvas sizing.
- `src/app/api/summarize/route.ts` — same-origin gate (403 before Ollama is called).
- `src/lib/same-origin.ts` (new) — Origin (loopback + same port) or Sec-Fetch-Site check.
- `ops/datum-user.sh` — ISS-056: `setsid` start, `kill -- -PGID` stop with TERM then KILL,
  group-alive checks, `start` recovers from a stale pidfile.
- `ops/datum-smoke.sh` (new) — start → `/api/events` 200 → stop → `ss` shows nothing on the port →
  start again → 200 → summarize cross-site 403 → stop. Prints `PASS-ISS-056`.
- `ops/DATUM-USER-INSTALL.md` — `chmod +x` after unzip, smoke instructions.
- Tests: `src/lib/same-origin.test.ts` (5), `src/lib/ops-smoke.test.ts` (3),
  `src/lib/facts.test.ts` (+1 globe framing test).

## Kept, not changed (verified by reading source)

- Route hook: `GET /api/events` (only `events`, `summarize`, `session` routes exist; no `/api/refresh`).
- 15 s settled poll, 5 s while fetching (`src/lib/boot.ts`), always-on rail.
- Boot-warm via `src/instrumentation.ts` → `bootWarm` → `warmDesk`.
- Okkin talk client is loopback-only (`127.0.0.1` only, refuses `localhost`, https, LAN).
- No 2D office clone added.

## Summarize model

- `src/lib/okkin.ts`: default model is now `abliterant/qwen3.5-rana:9b-q4_K_M` (`OLLAMA_MODEL` still overrides), body sends `think: false` and `keep_alive: "1m"`, and an Ollama 404 returns
  `Ollama on 127.0.0.1 has no model "<id>". Pull it on this machine with: ollama pull <id>` (route still 503).
- `src/lib/okkin.test.ts`: mocked-`fetch` tests for the default body, the 404 message, and a 200 summary. No real Ollama call.
- `OKKIN-RUNBOOK.md`: pull line names the Okkin model; body/model/keep_alive sentence updated.

```
npx tsc --noEmit   -> exit 0, 0 errors
npx vitest run     -> Test Files  16 passed (16) | Tests  58 passed (58)
```

## Test counts (to fill after `npm test`)

Not run in my session — see Status.

## T5 fix

**Root cause.** `readSnapshot()` called `buildDesk()` on every request. `buildDesk` prepared
every feed item, then ran an O(n²) near-duplicate cluster and an O(n²) location/cluster pass.
GDELT `expandPins` adds one pin per mention across 17 quarter-hour files, so the prepared set was
huge and each request burned ~4 s of CPU. Meanwhile `readSnapshot` also polled `bootReady` in a
loop, calling `snapshot()` (another full `buildDesk`) just to count political rows, and the page
loader awaited the same work. Result: every warm request rebuilt the desk, next-server sat at 70%,
and 40-deep bursts starved most requests past 60 s.

**Fix.**

- `src/lib/desk-store.ts` (new) — warm snapshot store on `globalThis`: published snapshot plus a
  version key. Warm reads are a key match and never build; concurrent cold readers share a single
  synchronously registered flight (single-flight, added in a vitest).
- `src/lib/cache.ts` — the poller (`kick` → `refreshDue`) rebuilds and publishes the snapshot
  after each refresh; `warmDesk` publishes the seed snapshot. `readSnapshot` only reads the store,
  no `bootReady` spin and no per-request `buildDesk`. `readPageSnapshot` serves warm at once and
  bounds a cold start to 2.5 s, then paints an empty `phase: "fetching"` snapshot (client poll
  fills it) so the page never blocks on a full assemble.
- `src/lib/assemble.ts` — split `buildDesk` into a memoised, clock-independent `locate` pass
  (location + O(n²) clustering, keyed by a poller slot stamp, 4 slots) and a thin clock pass
  (`mustSeeTier`, freshness, rail/depth). The poller's repeated rebuilds now skip the clustering.
- `src/app/page.tsx` — uses `readPageSnapshot`.
- `src/lib/desk-store.test.ts` (new) — warm read is free, 20 concurrent cold readers run one
  build, dirty version rebuilds once, memo reuses clustering but clones `firstSeen`.

**Unchanged.** Response shape (`GET /api/events` body is the same `Snapshot`), 15 s settled /
5 s fetching client poll (`railPollPlan`), boot-warm via `src/instrumentation.ts` → `bootWarm` →
`warmDesk("boot")`.

**Smoke** (seed mode, `127.0.0.1:43199`, `PORT=43199 ops/datum-user.sh stop` — port shows 0
listeners after): warm `GET /api/events` 43 ms / 6 ms / 5 ms; `GET /` 87 ms; 160 requests at
concurrency 40 (120 × `/api/events`, 40 × `/`): 160 OK, p50 110 ms, p95 122–175 ms, max 197 ms.
Not a live-feed smoke: this work dir has no `data/` cache and a live cold start fetches feeds, so
the load numbers are seed-mode.

**Results.**

```
npx tsc --noEmit   -> tsc: 0 errors
npx vitest run     -> Test Files  16 passed (16)
                      Tests  56 passed (56)
npm run build      -> compiled successfully; routes: / ƒ, /api/events ƒ, /api/session ƒ,
                      /api/summarize ƒ, /unlock ○
```


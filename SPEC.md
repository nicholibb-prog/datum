# Datum — one-shot build contract

Build a personal geopolitical desk. One Next.js app. No database, no account system, no model call on the refresh path. The operator reads the items and decides what they mean. The software does not.

## Screen

- A true geographic globe: Natural Earth admin-0 on a constant-radius WGS84 sphere via `react-globe.gl`. No map tiles. No Web Mercator. Antarctica stays. Do not reverse polygon rings.
- A side rail of up to 100 political items in a rolling 24 hours. An item stays only when it matches a desk or a material rule. An official label alone does not keep an item. Must-see items are kept 36 hours. Physical items (quakes, storms) sit in a separate section, off until opened. Soft news from a world feed does not fill the rail.
- Liquid glass on the rail and the top nest shell only. Do not put `backdrop-filter` on an ancestor of the WebGL canvas.
- Matryoshka clicks: globe country opens the region shell, a country opens its items, an item opens the record, the record opens source links. Escape and “Close shell” step out one level. The rail may open an item with the outer shells already stacked.
- Desktop and a narrow layout. Empty, stale, and partial-feed states say what happened and that the desk will try again.
- Times show UTC and the viewer’s zone, each labeled.

## Facts, not a verdict

- Store title, link, and time. Do not store feed descriptions or article bodies.
- Do not rewrite or translate headlines.
- Do not score tone, Goldstein, trust, or politics. Do not color an outlet by class. Do not sort state outlets last. Do not hide any listed source.
- Corroboration copy is “Reported by N outlets” or “Single listed source”. Never “confirmed”.
- A country highlight means the title named that country. A dot means a city-level GDELT match whose place token is in the title, or a dataset coordinate. A missing dot is a valid result.
- The Kushner desk is the public name plus Abraham Accords, Affinity Partners, envoy, or the diplomatic terms in `src/lib/desks.ts`. No family, no addresses, no private life.
- Disputed names (Kashmir, South China Sea, Jerusalem) are not assigned to one country’s polygon by themselves.

## Must see

Title rules and the official / two-domain / dataset gate are in `src/lib/must-see.ts`. The badge text is the rule gloss. A blog that is not on the allow-list cannot create a seal. GDELT `NumSources`, `AvgTone`, and `GoldsteinScale` are not inputs.

## Refresh (synchronous path)

This section is the only thing on the browser-visible refresh path. It is synchronous by contract: a request goes out, a response or a named failure comes back, the item list is updated. Nothing here waits on a model, a queue, or another process.

- Server memory only. The process polls due feeds about once a minute whether or not a browser is open. Client polls `GET /api/events` every 15 seconds with `cache: no-store`.
- Upstream RSS about every 10 minutes, official feeds every 30 minutes, MOFA every 6 hours, USGS and GDELT every 15 minutes. One request at a time per host. Send `If-None-Match` when you have it. On 429 or 403, back off that host.
- A failed feed keeps its last items and is named in the source list. Never invent a headline to fill a gap.
- Cap after the window filter. The cap is volume, not importance, except that must-see cards are kept ahead of ordinary ones so the seal stays visible.
- The poll path never calls a model and never blocks on the triage sidecar. If the sidecar is down, late, or slow, the feeds poll and the rail renders exactly as it would without it.

## Triage sidecar (asynchronous, optional)

Okkin and DeepSeek triage is a separate background process that consumes what the refresh path already stored. It must not move onto the refresh path.

- Input is stored items only: title, link, time. The sidecar writes its own outputs (lane state, verdicts, ledger rows) beside the app, never into the feed poll loop.
- The refresh path does not wait for a triage result. An item appears in the rail as soon as its feed said so; triage may annotate it later or never.
- A sidecar failure is recorded and retried on its own schedule (see `ops/` and the per-source budget). It is reported as a triage failure, not as a feed failure, and it never marks the desk stale.
- Turning the sidecar off leaves the desk fully working. Its outputs are an overlay, not a source of items.


## Security

- No third-party scripts, fonts from a CDN, or tile servers. `next/font` is self-hosted.
- Security headers in `next.config.ts`. External links are `rel="noopener noreferrer"` and http(s) only.
- Titles are stripped of tags and rendered as text.
- `DASH_TOKEN`, when set, is required as an httpOnly cookie or `x-datum-token`. Unset means local open access. Say that in the README.

## Done when

- `npm test` passes the rule, dedupe, and pin files.
- A cold `GET /api/events` returns real titles from the live feeds or a named feed error, with `stale: true` only when nothing answered.
- The globe rotates, a country opens a shell, Escape closes it, and the rail updates without a reload.

# What Datum promises

A personal geopolitical desk. One Next.js app. No database, no account system, and no model call before a headline is shown. The operator reads the items and decides what they mean. The software does not.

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
- Do not score tone, Goldstein, trust, or politics. A model label (see Sorting by model) is not a score, and it names who gave it. Do not color an outlet by class. Do not sort state outlets last. Do not hide any listed source.
- Corroboration copy is “Reported by N outlets” or “Single listed source”. Never “confirmed”.
- Wires side by side shows the same nine wires for every story, in alphabetical order, each with its own headline or “Silent”. “Disputed” appears only when one wire’s headline denies the very act another wire’s headline reports (`src/lib/wire-board.ts`), and it says who carries which, not who is right. In doubt it says nothing.
- A country highlight means the title named that country. A dot means a city-level GDELT match whose place token is in the title, or a dataset coordinate. A missing dot is a valid result.
- The Kushner desk is the public name plus Abraham Accords, Affinity Partners, envoy, or the diplomatic terms in `src/lib/desks.ts`. No family, no addresses, no private life.
- Disputed names (Kashmir, South China Sea, Jerusalem) are not assigned to one country’s polygon by themselves.

## Must see

Title rules and the official / two-domain / dataset gate are in `src/lib/must-see.ts`. The badge text is the rule gloss. A blog that is not on the allow-list cannot create a seal. GDELT `NumSources`, `AvgTone`, and `GoldsteinScale` are not inputs.

## Refresh (synchronous path)

This section is the only thing on the browser-visible refresh path. It is synchronous by contract: a request goes out, a response or a named failure comes back, the item list is updated. Nothing here waits on a model, a queue, or another process.

- Headlines live in server memory. The process reads due feeds whether or not a browser is open. An open page asks `GET /api/events` every 15 seconds and gets an empty "nothing new" answer while nothing it shows has changed.
- Wires, broadcasters and quake feeds are read about every minute, all others at least every two minutes (`src/lib/freshness.ts`), and the GDELT place index every 15 minutes. One request at a time per host. An unchanged feed answers with an empty 304. On 429 or 403, back off that host.
- Goal: 95 of 100 headlines appear within 20 minutes of the source publishing them (`P95_GOAL_MS` in `src/lib/lag-math.ts`).
- No address is read twice (`src/lib/feeds-free.test.ts`).
- A failed feed keeps its last items and is named in the source list. Never invent a headline to fill a gap.
- Cap after the window filter. The cap is volume, not importance, except that must-see cards are kept ahead of ordinary ones so the seal stays visible.
- Reading feeds never waits for a model. If the models are down, late or slow, the page is exactly as it would be without them, minus the labels.

## Sorting by model (optional)

Every headline gets a label from word rules at once. A model may add its own label later, in the background.

- DeepSeek does the sorting, asked through the Jev Command Center on this computer (`src/lib/deepseek-lane.ts`), which holds the key. A local model through Ollama is the stand-in, or does all of it when chosen.
- A model sees the title and the outlet of a headline, nothing else. Titles are fenced and treated as data.
- Only headlines from the list, Must see headlines, and ones from the last day that the word rules could not place are asked about, each once. Labels are kept in `data/triage-ledger.jsonl`, so a restart neither loses them nor asks again.
- A call waits for a full batch of 25, or for two hours. With nothing new there is no call.
- The label is shown on the headline with the name of the model that really answered, also when Jev hands a call to its local model, and its reason on the headline's page. It never hides, moves or seals a headline the word rules placed. A model's "yes" can bring back one they could not place.
- Titles with contact details or a private person's details never go to DeepSeek (`src/lib/privacy-gate.ts`).
- Money: before each call the most it can cost is held against the daily limit, and afterwards the real usage is booked. Over the limit there is no call.
- One failure stops the model, not the headlines: it rests from 2 up to 30 minutes and is tested with one call. An outage never uses up a headline's tries. The page, `npm run triage -- status` and `/api/triage/status` say what is wrong in plain words.

## Security

- No third-party scripts, fonts from a CDN, or tile servers. `next/font` is self-hosted.
- Security headers in `src/lib/security-headers.ts`, the script policy in `src/lib/csp.ts`. External links are `rel="noopener noreferrer"` and http(s) only.
- Titles are stripped of tags and rendered as text.
- `DASH_TOKEN`, when set, is required as an httpOnly cookie or `x-datum-token`. Unset means anyone on this computer can open the page.

## Done when

- `npm run typecheck`, `npm run lint`, `npm run coverage`, `npm run build` and `npm run test:e2e:all` pass.
- A cold `GET /api/events` returns real titles from the live feeds or a named feed error, with `stale: true` only when nothing answered.
- The globe turns, a country opens a shell, Escape closes it, and the list updates without a reload.

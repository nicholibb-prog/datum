# Datum

A personal geopolitical desk. It polls public feeds, keeps the titles, and draws them on a geographic globe. There is no model in the refresh path, no tone score, and no ranking of outlets.

The globe is a WGS84 sphere. Country shapes are Natural Earth 110m, unprojected, so relative area is the sphere’s area. It is not a Web Mercator map.

## Run

```bash
npm install
npm run dev
```

Open [Datum](http://127.0.0.1:43123) while developing. `next.config.ts` allows `127.0.0.1` as a dev origin. Without that allow-list, Next blocks the refresh socket and the globe never starts.

To leave the desk running after you close the browser:

```bash
npm run build
npm start
```

`npm start` listens on port **43123** (`PORT` overrides it; the unit does not) and polls due feeds about once a minute. The poll timer is unref'd so a bare process can exit; `ops/datum.service` and `npm start` keep the process up, and the server boot hook starts the poller without waiting for a browser. No model call is made on that path. The socket defaults to `127.0.0.1`. A non-loopback `BIND_HOST` is used only when `DASH_TOKEN` is set; without the token the process stays on loopback. A free tunnel is not part of the desk. The unit that restarts on failure and pins `127.0.0.1:43123` is `ops/datum.service`.

The browser asks `/api/events` as soon as the page loads, then every 5 seconds while sources are still being fetched and every 15 seconds after that. An empty rail says whether the desk is still fetching, which feed failed, or that headlines arrived and none matched.

`DATUM_SEED=1` fills the rail with a labeled fixture and does not call the public feeds. Leave it unset for live rows.

```bash
npm test
npm run lint
```

## What a card is

The rail keeps an item when it matches a desk or a material rule, up to 100. A card is a headline from a source on the list, stored with its link and time. Article text is not copied. “Reported by 2 outlets” means two listed domains carried matching headlines. It does not mean the claim has been checked. A single listed source stays on the rail and does not receive a must-see seal.

Outlet class is a structural label, the same color for every class: Wire, Broadcaster, State, Press, Official, Dataset. State-owned publishers stay on the rail on the same timer as everyone else. Any view shows at most 8 items from one outlet.

## Must see

A seal appears only when a title matches a material rule, the item names a country or a desk, the item is inside the 7-day depth window, and one of these is true: an official source, two listed domains, or a dataset alert (USGS magnitude / alert rules, GDACS red). Items older than 7 days do not count toward that depth shell. The gloss is the rule name. The rules live in `src/lib/must-see.ts` and `src/lib/depth.ts`.

## Lock

With `DASH_TOKEN` unset, the desk is open on loopback only (`127.0.0.1` by default, port 43123). Setting `DASH_TOKEN` requires the token on every page and API route except the health probe. It also allows a non-loopback `BIND_HOST`. Do not put the token in the shell history of a shared machine if you can avoid it, and do not commit it. Responses carry a per-request Content-Security-Policy (a nonce on scripts in production; styles stay inline because React sets style attributes). Other headers are `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`. Production also sends `X-Frame-Options: DENY`.

```bash
DASH_TOKEN='replace-with-a-long-random-string' BIND_HOST=127.0.0.1 npm run dev
```

The unlock page sets an httpOnly cookie signed with HMAC. The signing key is `SESSION_SECRET` if that is set, otherwise the process writes a new key to `data/session-secret` with mode `0600` the first time it needs one. That file is gitignored. API clients can send `x-datum-token` instead of the cookie. The cookie is not the token itself.

## Sources

Wires: Associated Press via its public Flipboard RSS (links to apnews.com) and Reuters via the public Google News RSS limited to reuters.com/world. Reuters no longer publishes its own RSS. World RSS and Atom from BBC (world, Africa, Middle East), Euronews, Politico Europe, Al Jazeera, France 24 (section feeds), Deutsche Welle, The Guardian, NPR, The Japan Times, The Moscow Times, TASS, Anadolu, Ukrinform, Ukrainska Pravda, Arab News, Middle East Eye, Al-Monitor, The Jerusalem Post, Africanews, Balkan Insight, Le Monde in English, CGTN, UN News, IAEA, Taiwan MOFA, the Department of War feed, US travel advisories (Level 4 changes inside 72 hours only), UK FCDO, and the Federal Register for OFAC and BIS. State outlets stay labeled and are not hidden. Physical layer, off until you open it: USGS and GDACS. Place dots come from the GDELT 15-minute export only when the URL matches and the city name is in the headline. Country centroids are not drawn.

A feed that answers 429 or 403 backs off that host only, exponentially, and not sooner than `Retry-After`. Other hosts keep their own schedule. On 429 or 403 the last items stay.

Local summaries, if you want them, are a separate Okkin process against Ollama on `127.0.0.1` only. See `OKKIN-RUNBOOK.md`. They are not part of refresh.

The browser talks only to this app. The server fetches upstream.

## For the next operator

`SPEC.md` is the build contract: sources, seals, globe, and what the desk refuses to do.

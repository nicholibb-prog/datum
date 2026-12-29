# Health endpoint contract (`/api/health`)

<!-- health-fields: ok warm feedsOk feedsFailed rows deskRows warmedAt ageMs phase stale freshness feedChanges -->

## Why the endpoint exists

A probe of `/` renders the whole page, so a slow build once looked like a dead
process. `/api/health` answers from the in-memory published snapshot only; it
never builds, never fetches, and answers while the desk is mid-refresh.

## Two answers, one status

`/api/health` **always answers 200** while the process can answer at all. It
never returns 401: a probe reads the status code only, so a 401 would read as
"down" and prove nothing. The gate is on the payload.

| Caller | Response body |
| --- | --- |
| `?probe=1` (any caller, any host) | `{"ok":true}` |
| `HEAD` (any caller, any host) | `{"ok":true}`, body dropped by the server |
| no token, non-loopback caller | `{"ok":true}` |
| no token, loopback caller, loopback bind | full detail |
| `x-datum-token: <DASH_TOKEN>` | full detail |
| valid `datum_session` cookie | full detail |
| wrong token / stale cookie | `{"ok":true}` |

Full detail is one JSON object with exactly the fields in the table below.
Adding, removing, or renaming a field requires editing this table and the
`health-fields` comment above; `src/lib/health-contract.test.ts` fails
otherwise.

## What "loopback" means

Both of these must hold:

1. the server is bound to a loopback address (`resolveBindHost`: `127.0.0.1`,
   `localhost`, `::1`). A desk bound to `0.0.0.0` has no loopback exemption —
   the token is the only way in; and
2. if `x-forwarded-for` is present, **every** hop in it is loopback. A proxy
   appends to that header, so checking all hops is what defeats a
   client-supplied `x-forwarded-for: 127.0.0.1` reaching a local reverse proxy.

## Status codes

| Status | Meaning |
|---|---|
| `200` | The process answered. For `?probe=1`, `HEAD`, or a caller without detail rights the body is only `{"ok":true}`. For an authorised caller it is the full detail below. `warm:false` is a normal startup state, not a failure: the poller has not published its first snapshot yet. |
| `503` | Reserved for "the process is up but cannot read its own snapshot store". The route does not emit it today; if it ever does, a probe should treat it as down. |
| anything else / no answer | Down or wedged. The probe fails. |

A `200` with `warm:false` must **not** be treated as a hang. A cold start can
take tens of seconds.

## Detail fields

| Field | Type | Meaning |
|---|---|---|
| `ok` | `true` | Literal process-level acknowledgement. Always `true` on a 200. |
| `warm` | boolean | True only when the poller has published a snapshot and the desk store says it is warm. False on a cold start. |
| `feedsOk` | number | Count of feeds whose latest slot is healthy (`ok`). A feed that errored but still has fresh kept rows counts here; see `feedsFailed` for the error list. |
| `feedsFailed` | string[] | Ids of feeds whose latest attempt failed or whose slot is not ok. Empty when every listed feed answered. |
| `rows` | number | Distinct desk rows (events + depth, deduplicated by id) in the published snapshot. Rail rows also live in depth, so they are counted once. |
| `deskRows` | number | Rows in the selected desk view (`snap.deskOf`), which can be smaller than `rows` after desk filtering. |
| `warmedAt` | number \| null | Epoch milliseconds when the published snapshot was generated. Null before the first publish. |
| `ageMs` | number \| null | `now - warmedAt`, clamped at 0. Null before the first publish. This is snapshot age, not process uptime. |
| `phase` | string \| null | Poller phase of the published snapshot (`fetching` or `settled`). Null before the first publish. |
| `stale` | boolean | True when no listed source answered for the published desk (or before the first publish). Rows shown are the last kept. |
| `freshness` | object | Freshness-buffer shape, counts only: `{samples, pastWindow, insertedFirst, shownInWindow, evicted, backwardStamps}`. Used to read a stalled lag p95 from the wire. |
| `feedChanges` | object | Last poll's churn per feed that moved: `{feedId: {added, removed}}`. Empty when nothing moved. |

## Examples

Cold process, no snapshot yet (authorised detail caller):

```json
{"ok":true,"warm":false,"feedsOk":0,"feedsFailed":[],"rows":0,"deskRows":0,"warmedAt":null,"ageMs":null,"phase":null,"stale":true,"freshness":{"samples":0,"pastWindow":0,"insertedFirst":null,"shownInWindow":0,"evicted":0,"backwardStamps":0},"feedChanges":{}}
```

Warm desk with one failed feed:

```json
{"ok":true,"warm":true,"feedsOk":40,"feedsFailed":["usgs"],"rows":512,"deskRows":480,"warmedAt":1790000000000,"ageMs":12000,"phase":"settled","stale":false,"freshness":{"samples":512,"pastWindow":3,"insertedFirst":"2026-11-26T11:00:00.000Z","shownInWindow":509,"evicted":0,"backwardStamps":0},"feedChanges":{"bbc-world":{"added":2,"removed":1}}}
```

Token-free probe:

```json
{"ok":true}
```

## Consumers

- The Jev Command Center reads `warm`, `ageMs`, `phase`, `stale` and `feedsFailed`
  (`src/lib/jev-contract.test.ts` holds every field it uses).

For "is it working?" use `/api/status` instead: green, amber or red with one plain
sentence, decided in `src/lib/desk-status.ts`. `npm run watch` prints a line when
that answer changes.

## By hand

Open `http://127.0.0.1:43123/api/health` in a browser on the same machine, or add
`?probe=1` for the token-free answer.

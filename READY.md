# READY

All eight items are in this tree. Existing dedupe, pin, and must-see tests still pass with the new ones.

## Tests

Command: `npm test`

```
 Test Files  11 passed (11)
      Tests  30 passed (30)
```

`npx tsc --noEmit` and `npx eslint src scripts` also exited 0.

## Changed files

- `.gitignore`
- `OKKIN-RUNBOOK.md`
- `README.md`
- `READY.md`
- `next.config.ts`
- `ops/datum.service`
- `package.json`
- `scripts/next-bind.mjs`
- `scripts/okkin.mjs`
- `src/app/api/session/route.ts`
- `src/components/dashboard.tsx`
- `src/components/nest.tsx`
- `src/instrumentation.ts`
- `src/lib/assemble.ts`
- `src/lib/bind-host.test.ts`
- `src/lib/bind-host.ts`
- `src/lib/cache.ts`
- `src/lib/depth-shell.test.ts`
- `src/lib/depth.ts`
- `src/lib/feeds.ts`
- `src/lib/host-backoff.test.ts`
- `src/lib/host-backoff.ts`
- `src/lib/okkin.test.ts`
- `src/lib/okkin.ts`
- `src/lib/outlet-cap.test.ts`
- `src/lib/outlet-cap.ts`
- `src/lib/session-cookie.test.ts`
- `src/lib/session-cookie.ts`
- `src/lib/systemd-unit.test.ts`
- `src/lib/types.ts`
- `src/lib/url.ts`
- `src/lib/wires.test.ts`
- `src/proxy.ts`

## What each item covers

1. Must-see needs a country or a desk, and only items from the last 7 days count toward the depth shell. `src/lib/depth.ts`, `src/lib/assemble.ts`, `src/lib/depth-shell.test.ts`.
2. The process binds `127.0.0.1` unless `DASH_TOKEN` is set, in which case it may bind `BIND_HOST` and the token is required. `src/lib/bind-host.ts`, `scripts/next-bind.mjs`, `src/proxy.ts`.
3. 429 and 403 back off per host, exponentially, and not sooner than `Retry-After`. `src/lib/host-backoff.ts`, `src/lib/cache.ts`.
4. The session cookie is HMAC-signed. The key is `SESSION_SECRET` or a mode `0600` file at `data/session-secret`, and it is not logged. `src/lib/session-cookie.ts`.
5. `ops/datum.service` uses `Restart=always` and `BIND_HOST=127.0.0.1`.
6. `OKKIN-RUNBOOK.md` runs the summarizer against Ollama at `127.0.0.1` only, with start, stop, and health, and no keys.
7. Every rail, country, and depth view keeps at most 8 items from one outlet. `src/lib/outlet-cap.ts`.
8. The default source list includes Associated Press and Reuters as wire feeds. `src/lib/feeds.ts`.

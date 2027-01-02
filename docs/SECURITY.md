# Security contract

One page for the reviewer: what is open, why, and what pins it.

## Token gate

`DASH_TOKEN` set means every page and every `/api/*` route needs either
`x-datum-token: <token>` or a signed `datum_session` cookie minted by
`/api/session`. `DASH_TOKEN` unset means the documented local open desk
(SPEC.md, Security).

Fail-closed rules (`src/lib/session-cookie.ts: credentialsAccepted`):

- every credential that is presented must be valid; a wrong header does not
  fall through to a valid cookie, and a stale cookie beside a valid header
  still refuses;
- header values are compared raw — `" token "`, `"   "`, `Bearer <token>`,
  `bearer <token>` and duplicate headers all fail;
- comparison is `sha256` + `timingSafeEqual`, so length is not leaked.

## Unauthenticated endpoints, justified

| Path | Why it is open | Contract |
| --- | --- | --- |
| `/unlock` | it is the page that asks for the token | no data; posts to `/api/session` |
| `/api/session` | mints the cookie | same-origin + fetch-metadata checked, rate-limited |
| `/api/health?probe=1`, `HEAD /api/health` | liveness probe; a 401 reads as "down" | `{"ok":true}` only |
| `/api/health` (detail) | — | **not open**: token holder or loopback caller only; everyone else gets `{"ok":true}`. See `docs/HEALTH.md` |
| static assets (`/_next/static`, `/_next/image`, `favicon.ico`, any path with a dot) | bytes the browser needs before the cookie exists | matcher excludes them from the gate |

## Headers (production)

Set once in `src/lib/security-headers.ts`, applied by `next.config.ts` to
`/:path*`:

| Header | Value |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | `accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()` |
| `X-Powered-By` | removed (`poweredByHeader: false`) |

`Server:` is not emitted by Next and Node's HTTP server does not add one, so
the only version leak was `X-Powered-By: Next.js`, now off. A custom `Server` value would need a
custom server; `next start` has no supported hook for it. Recorded as a known
limit, not a fix.

## CSP

Per-request nonce, built in `src/lib/csp.ts`, set on the request *and* response
by `src/proxy.ts`. Production:

```
default-src 'self'; script-src 'self' 'nonce-<random>' 'strict-dynamic';
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self';
form-action 'self'; frame-ancestors 'none'
```

No `Content-Security-Policy-Report-Only` anywhere, and `next.config.ts`
deliberately sets no second policy (a second policy intersects and would drop
the nonce). Styles keep `'unsafe-inline'` because React writes `style`
attributes and an attribute cannot carry a nonce; scripts do not.

Dev relaxes `script-src` (`'unsafe-eval'`, `'unsafe-inline'`) and
`frame-ancestors *` so an editor can preview the page, and omits `X-Frame-Options`
for the same reason. Production is the boundary.

## Tests that pin all of this

- `src/lib/security-headers.test.ts` — header values, no duplicates, no second CSP.
- `src/lib/csp.test.ts` — nonce shape Next accepts, prod script sources.
- `src/proxy.test.ts` — 401/redirect/200 paths, 5 new attack shapes, enforcing
  nonce policy on `/` and `/unlock`, per-request nonce.
- `src/lib/health-route.test.ts` — probe vs detail for remote/loopback/token.
- `src/lib/scan-bundle-secrets.test.ts` — the bundle scanner can fail.

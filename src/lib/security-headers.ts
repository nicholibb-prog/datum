/**
 * Item 172 / G17: the security headers used to live inline in `next.config.ts`
 * with two defects — `Referrer-Policy` leaked the origin of every outbound
 * request, and `X-Frame-Options` was dropped entirely in dev, so a dev build
 * was framable. They are now one pure function so a test can assert the exact
 * production set without booting Next.
 *
 * The CSP is deliberately *not* here: it carries a per-request nonce and is
 * built in `src/lib/csp.ts`, then set by `src/proxy.ts`. A second policy in
 * `next.config.ts` would be intersected by the browser and would drop the
 * nonce source.
 */

export type SecurityHeader = { key: string; value: string };

/**
 * `no-referrer` (not `strict-origin-when-cross-origin`): the desk is a
 * single-origin app, so no third party ever needs to know where a click came
 * from, and a desk URL can carry a feed id.
 *
 * `X-Frame-Options: DENY` in production only. `frame-ancestors 'none'` in the
 * production CSP already refuses framing; the header is for older browsers.
 * Dev keeps the header off because the Cursor preview panel embeds the dev
 * server in an iframe (`buildCsp(..., true)` relaxes `frame-ancestors` to `*`
 * for the same reason). Production is the boundary this lane tests.
 *
 * `Permissions-Policy`: the globe needs no device API. Deny the lot.
 */
export function securityHeaders(isDev: boolean): SecurityHeader[] {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    ...(isDev ? [] : [{ key: "X-Frame-Options", value: "DENY" }]),
    { key: "Referrer-Policy", value: "no-referrer" },
    {
      key: "Permissions-Policy",
      value:
        "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
    },
  ];
}

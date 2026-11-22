/**
 * Item 172: the CSP shipped `script-src 'self' 'unsafe-inline'`, which is the
 * same as no script policy at all -- any injected inline script runs. A nonce
 * is the fix, and Next supports it natively: while rendering, Next reads the
 * **request** `content-security-policy` header, extracts the first valid
 * `'nonce-...'` from `script-src` (or `default-src`), and stamps that nonce on
 * every script tag it emits.
 *
 * Verified in the installed tree:
 *   node_modules/next/dist/server/app-render/get-script-nonce-from-header.js
 *   node_modules/next/dist/server/render.js:345
 *   node_modules/next/dist/server/route-modules/app-page/parse-request-headers.js:30
 *
 * So `proxy.ts` sets that request header (and the identical response header,
 * which is what the browser enforces), and no component has to know about it.
 */
export const NONCE_HEADER = "x-nonce";

export function createNonce(bytes = 16): string {
  const raw = new Uint8Array(bytes);
  crypto.getRandomValues(raw);
  // Base64 keeps every value inside the charset Next accepts:
  // /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Production drops `'unsafe-inline'` from scripts and lets the nonce carry
 * Next's own inline bootstrap and flight data. Styles keep `'unsafe-inline'`:
 * React writes style attributes, and an attribute cannot carry a nonce.
 *
 * Dev keeps `'unsafe-eval'` (HMR needs it) and `'unsafe-inline'` (dev overlays
 * and error pages inject scripts without a nonce); the boundary being tested
 * here is production.
 */
export function buildCsp(nonce: string, isDev: boolean): string {
  const script = isDev
    ? ["'self'", "'unsafe-inline'", "'unsafe-eval'", `'nonce-${nonce}'`]
    : ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
  return [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Dev preview in Cursor is an iframe. frame-ancestors 'none' paints that
    // panel blank. Production still refuses to be framed.
    isDev ? "frame-ancestors *" : "frame-ancestors 'none'",
  ].join("; ");
}

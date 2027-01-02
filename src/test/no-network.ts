/**
 * Unit tests never touch the internet. A test that needs an answer stubs fetch
 * or runs its own server on this machine; anything else fails like a dead line,
 * here and in CI alike.
 */
const real = globalThis.fetch;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { hostname } = new URL(input instanceof Request ? input.url : String(input));
  if (hostname === "127.0.0.1" || hostname === "localhost") return real(input, init);
  throw new TypeError("fetch failed: unit tests have no network");
}) as typeof fetch;

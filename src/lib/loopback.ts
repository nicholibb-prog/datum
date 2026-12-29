/**
 * R-05: `/api/health` used to answer any caller with the whole desk summary —
 * feed ids, failure reasons, row counts. The supervisor needs a probe that
 * never 401s, but that does not mean the data is free.
 *
 * The detailed body is only served to a caller that is provably local:
 *
 *  - the server must be listening on a loopback address (`resolveBindHost`
 *    forces loopback when no token is set), otherwise a remote caller could
 *    reach it, and only the token may unlock the detail; and
 *  - if a forwarding proxy is in front, **every** hop in `x-forwarded-for`
 *    must be loopback. Checking every hop (not the first) is what defeats a
 *    client-supplied `x-forwarded-for: 127.0.0.1`, which a proxy appends to
 *    rather than replaces.
 *
 * Anything else gets `{ok:true}` and nothing more.
 */

const V4_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

/** True for `127.0.0.0/8`, `::1`, and the IPv4-mapped form `::ffff:127.x.x.x`. */
export function isLoopbackAddress(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return false;
  const bare = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (bare === "::1" || bare === "localhost") return true;
  const mapped = bare.startsWith("::ffff:") ? bare.slice("::ffff:".length) : bare;
  if (!V4_LOOPBACK.test(mapped)) return false;
  // 127.0.0.0/8 only; reject a malformed octet such as 127.999.1.1.
  return mapped.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255);
}

/**
 * @param forwardedFor the raw `x-forwarded-for` header, or null when absent.
 * @param bindHost the address the server actually listens on.
 */
export function requestIsLoopback(input: { forwardedFor?: string | null; bindHost: string }): boolean {
  if (!isLoopbackAddress(input.bindHost)) return false;
  const raw = (input.forwardedFor ?? "").trim();
  if (!raw) return true;
  const hops = raw.split(",").map((hop) => hop.trim()).filter(Boolean);
  return hops.length > 0 && hops.every(isLoopbackAddress);
}

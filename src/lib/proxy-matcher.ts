/**
 * Item 84: the proxy ran on every request except three hard-coded paths, so
 * each icon, font and source-map hit paid for the session check (and any
 * session-file read it does). A request for a path with a file extension is a
 * static asset in this tree -- every page and API route is extension-free -- so
 * it can skip the proxy entirely.
 *
 * Kept in its own module so a test can compile the same string the framework
 * receives; `next` treats it as a path-to-regexp pattern, and this one is plain
 * enough that the equivalent RegExp is exact.
 */
export const PROXY_MATCHER = "/((?!_next/static|_next/image|favicon.ico|.*\\.[^/]+$).*)";

/** The same rule, compiled, for tests and for anyone reasoning about it. */
export function matcherPattern(): RegExp {
  // Path-to-regexp wraps the source in ^(?: ... )$; build the identical check.
  return new RegExp(`^(?:${PROXY_MATCHER})$`);
}

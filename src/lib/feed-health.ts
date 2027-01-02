import type { FeedHealth } from "@/lib/types";

/**
 * SPEC §Refresh: "A failed feed keeps its last items and is named in the source
 * list." `feedHealthOk` calls a feed ok while its last success is inside the
 * window even when the last attempt errored, so partitioning on `ok` alone
 * files a 429/403/timeout feed under "answered" and never names it. A feed is
 * failed when it is not ok OR when it carries an error; the two lists cover
 * every feed exactly once, so no source can be dropped from the panel.
 */
export function sourceLists(feeds: readonly FeedHealth[]): { failed: FeedHealth[]; ok: FeedHealth[] } {
  return {
    failed: feeds.filter((feed) => !feed.ok || Boolean(feed.error)),
    ok: feeds.filter((feed) => feed.ok && !feed.error),
  };
}

/**
 * The panel used to print the raw status (`(429)`), which explains nothing, and
 * called every row "did not answer" even when the host did answer with a
 * refusal. 429 and 403 both put the host on the backoff clock (host-backoff).
 */
export function feedErrorNote(error: string | null): string {
  if (!error) return "no answer yet";
  if (error === "429") return "rate limited (429); backing off";
  if (error === "403") return "blocked (403); backing off";
  if (error === "timeout") return "timed out";
  if (/^\d{3}$/.test(error)) return `HTTP ${error}`;
  return error;
}

/**
 * One failed-source row: name, why, and how many of its last items are still
 * on the desk. The count is the server's kept row set for that feed, so a
 * failed feed can never read as if it had been emptied.
 */
export function sourceLine(feed: FeedHealth): string {
  const kept = feed.count > 0 ? ` · ${feed.count} ${feed.count === 1 ? "item" : "items"} kept` : "";
  return `${feed.label} · ${feedErrorNote(feed.error)}${kept}`;
}

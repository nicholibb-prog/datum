/**
 * t2548: free source additions. Only feeds that need no key and no signup,
 * with a static URL (no query string that could carry an identity), and none
 * already in the registry; the test pins all of that.
 */
import type { FeedKind } from "@/lib/feeds";
import type { Layer, OutletClass } from "@/lib/types";

export interface FreeFeed {
  id: string;
  label: string;
  url: string;
  outlet: string;
  outletCountry: string | null;
  outletClass: OutletClass;
  layer?: Layer;
  minutes: number;
  kind?: FeedKind;
  language?: string;
}

function f(id: string, label: string, url: string, outlet: string, country: string | null, cls: OutletClass, minutes: number): FreeFeed {
  return { id, label, url, outlet, outletCountry: country, outletClass: cls, minutes };
}

export const FREE_FEEDS: FreeFeed[] = [
  f("khaosod-english-desk", "Khaosod English Desk", "https://www.khaosodenglish.com/feed/", "Khaosod English", "THA", "local_press", 20),
  f("thediplomat", "The Diplomat", "https://thediplomat.com/feed/", "The Diplomat", null, "local_press", 20),
  f("independent-world", "The Independent World", "https://www.independent.co.uk/news/world/rss", "The Independent", "GBR", "local_press", 15),
  f("toi-world", "Times of India World", "https://timesofindia.indiatimes.com/rssfeeds/-2128936835.cms", "Times of India", "IND", "local_press", 15),
  f("japan-forward", "Japan Forward", "https://japan-forward.com/feed/", "Japan Forward", "JPN", "local_press", 30),
];

/** True only for a plain http(s) URL with nothing key-like in the query. */
export function freeFeedOk(feed: FreeFeed): boolean {
  try {
    const url = new URL(feed.url);
    return (url.protocol === "https:" || url.protocol === "http:") && !/key|token|secret|sig|auth|api/i.test(url.search);
  } catch {
    return false;
  }
}

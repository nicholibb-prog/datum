import { WIDENED_FEEDS } from "@/lib/feeds-widened";
import { DS4_FEEDS } from "@/lib/feeds-ds4";
import { freeFeeds } from "@/lib/feeds-free-registry";
import type { Layer, OutletClass } from "@/lib/types";

export type FeedKind = "rss" | "atom" | "usgs" | "gdacs" | "federal";

export interface Feed {
  id: string;
  label: string;
  url: string;
  outlet: string;
  outletCountry: string | null;
  outletClass: OutletClass;
  language: string;
  layer: Layer;
  intervalMs: number;
  kind: FeedKind;
  /**
   * "no" for trackers and Google News aggregation queries. Their items are
   * shown and attributed, but they never count toward corroboration, because
   * a tracker is not an independent listing of the underlying report.
   */
  verify?: "no";
  /** "browser" only for hosts that reject the Datum user agent. */
  agent?: "browser";
  /** Per-feed fetch budget; item 1: one global 12 s value starved slow hosts. */
  timeoutMs?: number;
}

/**
 * Item 1: official and dataset portals answer slowly (multi-second origin
 * renders, EU press corner), while wires are fast. A single 12 s budget meant
 * a slow official feed was always marked failed even when its content arrived
 * on the retry. Fast lanes keep the short budget; slow classes get 20 s.
 */
export function feedTimeoutMs(feed: Pick<Feed, "outletClass" | "timeoutMs">): number {
  if (feed.timeoutMs) return feed.timeoutMs;
  return feed.outletClass === "official" || feed.outletClass === "dataset" ? 20_000 : 12_000;
}

const MIN = 60_000;

/**
 * Original 43 feeds, then the widened registry from feeds-widened.ts
 * (geo-t2397u). Ids are unique across both; widenFeeds throws on a clash.
 */
export const ENLARGED: Feed[] = [
  feed(
    "ap",
    "Associated Press",
    "https://flipboard.com/@associatedpress/top-stories-u7govdf1z.rss",
    "Associated Press",
    "USA",
    "wire",
    10,
  ),
  feed(
    "reuters",
    "Reuters",
    "https://news.google.com/rss/search?q=when:24h+site:reuters.com/world&hl=en-US&gl=US&ceid=US:en",
    "Reuters",
    null,
    "wire",
    10,
  ),
  feed("bbc", "BBC News", "https://feeds.bbci.co.uk/news/world/rss.xml", "BBC News", "GBR", "broadcaster", 10),
  feed("bbc-af", "BBC Africa", "https://feeds.bbci.co.uk/news/world/africa/rss.xml", "BBC News", "GBR", "broadcaster", 10),
  feed("bbc-me", "BBC Middle East", "https://feeds.bbci.co.uk/news/world/middle_east/rss.xml", "BBC News", "GBR", "broadcaster", 10),
  feed("euronews", "Euronews", "https://www.euronews.com/rss?level=theme&name=news", "Euronews", null, "broadcaster", 10),
  feed("politico-eu", "Politico Europe", "https://www.politico.eu/feed/", "Politico Europe", null, "local_press", 10),
  feed("moscowtimes", "The Moscow Times", "https://www.themoscowtimes.com/rss/news", "The Moscow Times", "RUS", "local_press", 10),
  feed("ukrinform", "Ukrinform", "https://www.ukrinform.net/rss/block-lastnews", "Ukrinform", "UKR", "state_outlet", 10),
  feed("pravda", "Ukrainska Pravda", "https://www.pravda.com.ua/eng/rss/view_news/", "Ukrainska Pravda", "UKR", "local_press", 10),
  // t2397: arabnews listed twice (a second id in feeds-ds4.ts polls the same
  // URL and inflates one outlet's row count). Feed.agent is the one full
  // agent that fixes its intermittent 403.
  arabNews(),

  feed("mee", "Middle East Eye", "https://www.middleeasteye.net/rss", "Middle East Eye", null, "local_press", 10),
  feed("almonitor", "Al-Monitor", "https://www.al-monitor.com/rss", "Al-Monitor", null, "local_press", 10),
  feed("jpost", "The Jerusalem Post", "https://www.jpost.com/rss/rssfeedsfrontpage.aspx", "The Jerusalem Post", "ISR", "local_press", 10),
  feed("africanews", "Africanews", "https://www.africanews.com/feed/rss", "Africanews", null, "broadcaster", 10),
  feed("balkan", "Balkan Insight", "https://balkaninsight.com/feed/", "Balkan Insight", null, "local_press", 10),
  feed("lemonde", "Le Monde", "https://www.lemonde.fr/en/rss/une.xml", "Le Monde", "FRA", "local_press", 10),
  feed("cgtn", "CGTN", "https://www.cgtn.com/subscribe/rss/section/world.xml", "CGTN", "CHN", "state_outlet", 10),
  feed("aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml", "Al Jazeera", "QAT", "state_outlet", 10),
  feed("f24-europe", "France 24 Europe", "https://www.france24.com/en/europe/rss", "France 24", "FRA", "state_outlet", 10),
  feed("f24-me", "France 24 Middle East", "https://www.france24.com/en/middle-east/rss", "France 24", "FRA", "state_outlet", 10),
  feed("f24-africa", "France 24 Africa", "https://www.france24.com/en/africa/rss", "France 24", "FRA", "state_outlet", 10),
  feed("f24-americas", "France 24 Americas", "https://www.france24.com/en/americas/rss", "France 24", "FRA", "state_outlet", 10),
  feed("f24-asia", "France 24 Asia", "https://www.france24.com/en/asia-pacific/rss", "France 24", "FRA", "state_outlet", 10),
  feed("dw", "Deutsche Welle", "https://rss.dw.com/xml/rss-en-world", "Deutsche Welle", "DEU", "state_outlet", 10),
  feed("guardian", "The Guardian", "https://www.theguardian.com/world/rss", "The Guardian", "GBR", "local_press", 10),
  feed("npr", "NPR", "https://feeds.npr.org/1004/rss.xml", "NPR", "USA", "broadcaster", 10),
  feed("japantimes", "The Japan Times", "https://www.japantimes.co.jp/feed/", "The Japan Times", "JPN", "local_press", 10),
  feed("tass", "TASS", "https://tass.com/rss/v2.xml", "TASS", "RUS", "state_outlet", 10),
  feed("anadolu", "Anadolu Agency", "https://www.aa.com.tr/en/rss/default?cat=world", "Anadolu Agency", "TUR", "state_outlet", 10),
  feed("un", "UN News", "https://news.un.org/feed/subscribe/en/news/all/rss.xml", "UN News", null, "official", 30),
  feed("iaea", "IAEA", "https://www.iaea.org/feeds/topnews", "IAEA", null, "official", 30),
  feed("mofa", "Taiwan MOFA", "https://en.mofa.gov.tw/OpenData.aspx?SN=3273AA376FB01416", "Taiwan MOFA", "TWN", "official", 360),
  feed("war", "Department of War", "https://www.defense.gov/DesktopModules/ArticleCS/RSS.ashx?ContentType=1&Site=945&max=20", "Department of War", "USA", "official", 30),
  feed("travel", "US travel advisories", "https://travel.state.gov/_res/rss/TAsTWs.xml", "US travel advisories", "USA", "official", 30),
  feed("fcdo", "UK FCDO", "https://www.gov.uk/search/news-and-communications.atom?organisations[]=foreign-commonwealth-development-office", "UK FCDO", "GBR", "official", 30, "atom"),
  feed("ofac", "Federal Register OFAC", "https://www.federalregister.gov/api/v1/documents.json?conditions%5Bagencies%5D%5B%5D=foreign-assets-control-office&per_page=20&order=newest", "Federal Register", "USA", "official", 30, "federal"),
  feed("bis", "Federal Register BIS", "https://www.federalregister.gov/api/v1/documents.json?conditions%5Bagencies%5D%5B%5D=industry-and-security-bureau&conditions%5Bterm%5D=export%20control&per_page=20&order=newest", "Federal Register", "USA", "official", 30, "federal"),
  feed("usgs45", "USGS M4.5+", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson", "USGS", "USA", "dataset", 15, "usgs", "physical"),
  feed("usgs-sig", "USGS significant", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_day.geojson", "USGS", "USA", "dataset", 15, "usgs", "physical"),
  feed("gdacs", "GDACS", "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,TC,FL,VO,DR,WF", "GDACS", null, "dataset", 30, "gdacs", "physical"),
];

function widenFeeds(base: Feed[]): Feed[] {
  const ids = new Set<string>();
  const all: Feed[] = [];
  for (const item of base) {
    if (ids.has(item.id)) throw new Error(`duplicate feed id ${item.id}`);
    ids.add(item.id);
    all.push(item);
  }
  for (const entry of [...WIDENED_FEEDS, ...DS4_FEEDS]) {
    if (ids.has(entry.id)) throw new Error(`duplicate feed id ${entry.id}`);
    ids.add(entry.id);
    all.push({
      id: entry.id,
      label: entry.label,
      url: entry.url,
      outlet: entry.outlet,
      outletCountry: entry.outletCountry,
      outletClass: entry.outletClass,
      language: entry.language ?? "en",
      layer: entry.layer ?? "political",
      intervalMs: entry.minutes * MIN,
      kind: entry.kind ?? "rss",
      ...(entry.verify === "no" ? { verify: "no" as const } : {}),
      ...(entry.agent === "browser" ? { agent: "browser" as const } : {}),
    });
  }
  return all;
}

export const FEEDS: Feed[] = widenFeeds([...ENLARGED, ...freeFeeds()]);

function arabNews(): Feed {
  return { ...feed("arabnews", "Arab News", "https://www.arabnews.com/rss.xml", "Arab News", "SAU", "local_press", 10), agent: "browser" };
}

function feed(
  id: string,
  label: string,
  url: string,
  outlet: string,
  outletCountry: string | null,
  outletClass: OutletClass,
  minutes: number,
  kind: FeedKind = "rss",
  layer: Layer = "political",
): Feed {
  return {
    id,
    label,
    url,
    outlet,
    outletCountry,
    outletClass,
    language: "en",
    layer,
    intervalMs: minutes * MIN,
    kind,
  };
}

export const GDELT_INDEX = "https://data.gdeltproject.org/gdeltv2/lastupdate.txt";
export const USER_AGENT = "Datum/1.0 (personal geopolitical desk)";
/** Honest identification for hosts that refuse the short agent string. */
export const BROWSER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36 Datum/1.0";

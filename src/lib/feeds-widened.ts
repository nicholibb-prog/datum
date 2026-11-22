import type { FeedKind } from "@/lib/feeds";
import type { Layer, OutletClass } from "@/lib/types";

/**
 * Widened source registry (geo-t2397u). Public feeds only: no keys, no
 * credentials, no login-only pages. Attribution and verification rules are
 * unchanged; these entries only add reporters.
 *
 * `verify: "no"` marks an aggregator or tracker feed whose own pages the copy
 * rule does not treat as a listed domain; it adds reporting but never
 * corroboration.
 *
 * Every URL below answered 200 with RSS/Atom in the probe run recorded in
 * /home/oc/geo-feed/work/probe-after.txt. `agent: "browser"` is used only for
 * hosts that reject the Datum user agent (US State Department).
 */
/**
 * Retired 2026-11-22 (feed audit): https://www.sabcnews.com/ fails TLS from
 * this host (curl: status 000, certificate error) and
 * https://www.securitycouncilreport.org/feed answers a Cloudflare challenge
 * (403 "Just a moment...") after every retry. Both failed on every poll and
 * spent the retry budget; restore only with a URL that answers 200.
 */
export interface WidenedFeed {
  id: string;
  label: string;
  url: string;
  outlet: string;
  outletCountry: string | null;
  outletClass: OutletClass;
  minutes: number;
  kind?: FeedKind;
  layer?: Layer;
  language?: string;
  verify?: "no";
  agent?: "browser";
}

const G = "https://news.google.com/rss/search?q=when:24h+";

export const WIDENED_FEEDS: WidenedFeed[] = [
  // ---- Wire services (public blogs and public search feeds) ----
  w("afp-world", "AFP world", G + "site:afp.com+world&hl=en-US&gl=US&ceid=US:en", "AFP", "FRA", "wire", 15, "rss", "political", "en", "no"),
  w("reuters-me", "Reuters Middle East", G + "site:reuters.com+israel+OR+iran+OR+gaza&hl=en-US&gl=US&ceid=US:en", "Reuters", null, "wire", 15, "rss", "political", "en", "no"),
  w("reuters-asia", "Reuters Asia", G + "site:reuters.com+china+OR+taiwan+OR+korea&hl=en-US&gl=US&ceid=US:en", "Reuters", null, "wire", 15, "rss", "political", "en", "no"),
  w("reuters-africa", "Reuters Africa", G + "site:reuters.com+africa+sudan+OR+sahel+OR+congo&hl=en-US&gl=US&ceid=US:en", "Reuters", null, "wire", 15, "rss", "political", "en", "no"),
  w("yonhap", "Yonhap", "https://en.yna.co.kr/RSS/news.xml", "Yonhap", "KOR", "wire", 10),
  w("ansamed", "ANSA Med", "https://www.ansa.it/sito/ansait_rss.xml", "ANSA", "ITA", "wire", 15),

  // ---- Government records (official; can anchor a seal) ----
  state("state-pr", "US State Dept press releases", "press-releases", 30),
  state("state-secretary", "US State Dept Secretary's remarks", "secretarys-remarks", 30),
  state("state-africa", "US State Dept Africa", "africa", 60),
  state("state-europe", "US State Dept Europe and Eurasia", "europe-and-eurasia", 60),
  w("state-sanctions", "US Treasury OFAC actions", "https://ofac.treasury.gov/rss.xml", "US Treasury", "USA", "official", 30, "atom"),
  w("fedreg-presidential", "Federal Register, presidential documents", "https://www.federalregister.gov/api/v1/documents.json?conditions%5Btype%5D%5B%5D=PRESDOCU&per_page=40&order=newest", "Federal Register", "USA", "official", 60, "federal"),
  w("fcdo-news", "UK FCDO news", "https://www.gov.uk/search/news-and-communications.atom?organisations%5B%5D=foreign-commonwealth-development-office", "UK FCDO", "GBR", "official", 30, "atom"),
  w("ec-press", "European Commission press", "https://ec.europa.eu/commission/presscorner/api/rss", "European Commission", null, "official", 30),
  w("european-council", "European Council", "https://www.consilium.europa.eu/en/rss/pressreleases.ashx", "European Council", null, "official", 30),
  w("cisa", "US CISA", "https://www.cisa.gov/news.xml", "US CISA", "USA", "official", 60),

  // ---- United Nations system ----
  w("un-sc-news", "UN Security Council news", "https://press.un.org/en/rss.xml", "UN Security Council", null, "official", 30),
  w("reliefweb-all", "ReliefWeb updates", "https://reliefweb.int/updates/rss.xml", "OCHA ReliefWeb", null, "official", 30),
  w("reliefweb-headlines", "ReliefWeb headlines", "https://reliefweb.int/updates/rss.xml?view=headlines", "OCHA ReliefWeb", null, "official", 15),
  w("un-news-peace", "UN News peace and security", "https://news.un.org/feed/subscribe/en/news/topic/peace-and-security/feed/rss.xml", "UN News", null, "official", 30),
  w("un-news-me", "UN News Middle East", "https://news.un.org/feed/subscribe/en/news/region/middle-east/feed/rss.xml", "UN News", null, "official", 30),
  w("un-news-africa", "UN News Africa", "https://news.un.org/feed/subscribe/en/news/region/africa/feed/rss.xml", "UN News", null, "official", 30),
  w("who-emergencies", "WHO news", "https://www.who.int/rss-feeds/news-english.xml", "World Health Organization", null, "official", 60),

  // ---- Regional outlets ----
  w("scmp", "South China Morning Post", "https://www.scmp.com/rss/91/feed", "SCMP", "HKG", "local_press", 10),
  w("kyivindependent", "The Kyiv Independent", "https://kyivindependent.com/feed/rss", "The Kyiv Independent", "UKR", "local_press", 10),
  w("africanews-all", "Africanews all news", "https://www.africanews.com/feed/", "Africanews", null, "broadcaster", 10),
  w("hkfp", "Hong Kong Free Press", "https://hongkongfp.com/feed/", "Hong Kong Free Press", "HKG", "local_press", 15),
  w("timesofisrael", "The Times of Israel", "https://www.timesofisrael.com/feed/", "Times of Israel", "ISR", "local_press", 10),
  w("haaretz", "Haaretz", "https://www.haaretz.com/srv/haaretz-latest-headlines", "Haaretz", "ISR", "local_press", 15),
  w("irna", "IRNA", "https://en.irna.ir/rss", "IRNA", "IRN", "state_outlet", 15),
  w("tehrantimes", "Tehran Times", "https://www.tehrantimes.com/rss", "Tehran Times", "IRN", "state_outlet", 15),
  w("ria", "RIA Novosti", "https://ria.ru/export/rss2/archive/index.xml", "RIA Novosti", "RUS", "state_outlet", 15),
  w("thehindu", "The Hindu", "https://www.thehindu.com/news/international/feeder/default.rss", "The Hindu", "IND", "local_press", 10),
  w("dawn", "Dawn", "https://www.dawn.com/feeds/home", "Dawn", "PAK", "local_press", 10),
  w("clarin", "Clarin", "https://www.clarin.com/rss/mundo/", "Clarin", "ARG", "local_press", 15),
  w("folha", "Folha de S.Paulo", "https://feeds.folha.uol.com.br/mundo/rss.xml", "Folha de S.Paulo", "BRA", "local_press", 15),
  w("middleeastmonitor", "Middle East Monitor", "https://www.middleeastmonitor.com/feed/", "Middle East Monitor", "GBR", "local_press", 15),
  w("premium-times", "Premium Times", "https://www.premiumtimesng.com/feed/", "Premium Times", "NGA", "local_press", 15),

  w("reuters-world", "Reuters world", G + "site:reuters.com/world&hl=en-US&gl=US&ceid=US:en", "Reuters", null, "wire", 10, "rss", "political", "en", "no"),
  w("thenewhumanitarian", "The New Humanitarian", "https://www.thenewhumanitarian.org/rss.xml", "The New Humanitarian", null, "local_press", 30),
  w("hrw", "Human Rights Watch", "https://www.hrw.org/rss/news", "Human Rights Watch", null, "local_press", 30),
  w("amnesty", "Amnesty International", "https://www.amnesty.org/en/latest/feed/", "Amnesty International", null, "local_press", 30),
  w("khaama", "Khaama Press", "https://www.khaama.com/feed/", "Khaama Press", "AFG", "local_press", 15),
  w("hurriyet", "Hurriyet Daily News", "https://www.hurriyetdailynews.com/rss", "Hurriyet Daily News", "TUR", "local_press", 15),

  // ---- Conflict, sanctions and election trackers (reporting, no corroboration) ----
  w("crisisgroup", "International Crisis Group", "https://www.crisisgroup.org/rss", "International Crisis Group", null, "dataset", 60, "rss", "political", "en", "no"),
  w("longwarjournal", "Long War Journal", "https://www.longwarjournal.org/feed", "Long War Journal", null, "local_press", 60),
  w("opensanctions", "OpenSanctions", "https://opensanctions.org/articles/rss/", "OpenSanctions", null, "dataset", 120, "rss", "political", "en", "no"),
  w("google-sanctions", "Sanctions news", G + "(sanctions+OR+designations+OR+asset+freeze)&hl=en-US&gl=US&ceid=US:en", "Sanctions tracker", null, "dataset", 30, "rss", "political", "en", "no"),
  w("google-elections", "Election results news", G + "(election+results+OR+electoral+commission+OR+runoff+OR+referendum)&hl=en-US&gl=US&ceid=US:en", "Election tracker", null, "dataset", 30, "rss", "political", "en", "no"),
  w("google-ceasefire", "Ceasefire and conflict news", G + "(ceasefire+OR+offensive+OR+airstrikes)&hl=en-US&gl=US&ceid=US:en", "Conflict tracker", null, "dataset", 30, "rss", "political", "en", "no"),
];

function state(id: string, label: string, slug: string, minutes: number): WidenedFeed {
  return w(id, label, `https://www.state.gov/rss-feed/${slug}/feed/`, "US State Department", "USA", "official", minutes, "rss", "political", "en", "yes", "browser");
}

function w(
  id: string,
  label: string,
  url: string,
  outlet: string,
  outletCountry: string | null,
  outletClass: OutletClass,
  minutes: number,
  kind: FeedKind = "rss",
  layer: Layer = "political",
  language = "en",
  verify: "yes" | "no" = "yes",
  agent: "browser" | "default" = "default",
): WidenedFeed {
  return {
    id,
    label,
    url,
    outlet,
    outletCountry,
    outletClass,
    minutes,
    kind,
    layer,
    language,
    verify: verify === "no" ? "no" : undefined,
    agent: agent === "browser" ? "browser" : undefined,
  };
}

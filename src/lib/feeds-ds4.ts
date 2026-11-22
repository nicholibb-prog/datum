import type { WidenedFeed } from "@/lib/feeds-widened";

/**
 * geo-t2397u ds4 widening pass (2026-11-15). Every URL below was fetched from
 * this host and answered 200 with RSS/Atom before being added; the probe log
 * is /home/oc/geo-feed/out/feeds-probe.tsv. Keys: none.
 */
export const DS4_FEEDS: WidenedFeed[] = [
  // ---- t2397 geo floor: keyless feeds probed 2026-11-15 ----
  // Arab News answers 200 from this host with the Datum agent, so the 403 was
  // cache/edge, not the URL; `browser` only sends a fuller agent + Accept-Language.
  { id: "arabnews-world", label: "Arab News", url: "https://www.arabnews.com/rss.xml", outlet: "Arab News", outletCountry: "SAU", outletClass: "local_press", minutes: 10, agent: "browser" },
  { id: "aawsat-en", label: "Asharq Al-Awsat English", url: "https://english.aawsat.com/feed", outlet: "Asharq Al-Awsat", outletCountry: "SAU", outletClass: "local_press", minutes: 15 },
  { id: "newarab", label: "The New Arab", url: "https://www.newarab.com/rss", outlet: "The New Arab", outletCountry: "GBR", outletClass: "local_press", minutes: 15 },
  { id: "gulf-times", label: "Gulf Times", url: "https://www.gulf-times.com/rssFeed/24", outlet: "Gulf Times", outletCountry: "QAT", outletClass: "local_press", minutes: 15 },
  // ---- Wire services / international broadcasters ----
  { id: "rfi-en", label: "RFI English", url: "https://www.rfi.fr/en/rss", outlet: "RFI", outletCountry: "FRA", outletClass: "broadcaster", minutes: 15 },
  { id: "france24-en", label: "France 24 English", url: "https://www.france24.com/en/rss", outlet: "France 24", outletCountry: "FRA", outletClass: "broadcaster", minutes: 15 },
  { id: "meduza-en", label: "Meduza English", url: "https://meduza.io/rss/en/all", outlet: "Meduza", outletCountry: "RUS", outletClass: "local_press", minutes: 15 },
  { id: "moscow-times", label: "The Moscow Times", url: "https://www.themoscowtimes.com/rss/news", outlet: "The Moscow Times", outletCountry: "RUS", outletClass: "local_press", minutes: 20 },
  // ---- Government / official ----
  { id: "ec-press-en", label: "European Commission press", url: "https://ec.europa.eu/commission/presscorner/api/rss?language=en", outlet: "European Commission", outletCountry: null, outletClass: "official", minutes: 30 },
  { id: "au-news", label: "African Union", url: "https://au.int/en/rss.xml", outlet: "African Union", outletCountry: null, outletClass: "official", minutes: 60 },
  { id: "ecowas", label: "ECOWAS", url: "https://www.ecowas.int/feed/", outlet: "ECOWAS", outletCountry: null, outletClass: "official", minutes: 60 },
  // ---- UN / humanitarian ----
  { id: "unsc-press", label: "UN Security Council press", url: "https://press.un.org/en/rss.xml", outlet: "UN", outletCountry: null, outletClass: "official", minutes: 30 },
  { id: "icrc-news", label: "ICRC news", url: "https://www.icrc.org/en/rss/news", outlet: "ICRC", outletCountry: null, outletClass: "official", minutes: 60 },
  { id: "msf-news", label: "MSF news", url: "https://www.msf.org/rss/all", outlet: "MSF", outletCountry: null, outletClass: "official", minutes: 60 },
  // ---- Regional outlets ----
  { id: "kyiv-independent", label: "The Kyiv Independent", url: "https://kyivindependent.com/feed/rss/", outlet: "The Kyiv Independent", outletCountry: "UKR", outletClass: "local_press", minutes: 10 },
  { id: "africa-news", label: "Africanews", url: "https://www.africanews.com/feed/rss", outlet: "Africanews", outletCountry: null, outletClass: "broadcaster", minutes: 15 },
  { id: "faz-politik", label: "FAZ Politik", url: "https://www.faz.net/rss/aktuell/politik/", outlet: "FAZ", outletCountry: "DEU", outletClass: "local_press", minutes: 20 },
  { id: "lemonde-intl", label: "Le Monde International", url: "https://www.lemonde.fr/international/rss_full.xml", outlet: "Le Monde", outletCountry: "FRA", outletClass: "local_press", minutes: 20 },
  { id: "bangkok-post", label: "Bangkok Post", url: "https://www.bangkokpost.com/rss/data/topstories.xml", outlet: "Bangkok Post", outletCountry: "THA", outletClass: "local_press", minutes: 20 },
  { id: "dawn-pk", label: "Dawn (Pakistan)", url: "https://www.dawn.com/feeds/home", outlet: "Dawn", outletCountry: "PAK", outletClass: "local_press", minutes: 20 },
  { id: "straits-times", label: "The Straits Times world", url: "https://www.straitstimes.com/news/world/rss.xml", outlet: "The Straits Times", outletCountry: "SGP", outletClass: "local_press", minutes: 20 },
  { id: "punch-ng", label: "Punch (Nigeria)", url: "https://punchng.com/feed/", outlet: "Punch", outletCountry: "NGA", outletClass: "local_press", minutes: 30 },
  { id: "hindustan-world", label: "Hindustan Times world", url: "https://www.hindustantimes.com/feeds/rss/world-news/rssfeed.xml", outlet: "Hindustan Times", outletCountry: "IND", outletClass: "local_press", minutes: 20 },
  // ---- Conflict, sanctions, election and rights trackers ----
  { id: "bellingcat", label: "Bellingcat", url: "https://www.bellingcat.com/feed/", outlet: "Bellingcat", outletCountry: null, outletClass: "dataset", minutes: 60, verify: "no" },
  { id: "gcaptain", label: "gCaptain (shipping/conflict)", url: "https://gcaptain.com/feed/", outlet: "gCaptain", outletCountry: null, outletClass: "dataset", minutes: 60, verify: "no" },
  { id: "amnesty-latest", label: "Amnesty International", url: "https://www.amnesty.org/en/latest/rss/", outlet: "Amnesty International", outletCountry: null, outletClass: "official", minutes: 60 },
  { id: "hrw-news", label: "Human Rights Watch", url: "https://www.hrw.org/rss/news", outlet: "Human Rights Watch", outletCountry: null, outletClass: "official", minutes: 60 },
  { id: "freedom-house", label: "Freedom House", url: "https://freedomhouse.org/rss.xml", outlet: "Freedom House", outletCountry: null, outletClass: "dataset", minutes: 120, verify: "no" },
  { id: "ifes", label: "IFES (elections)", url: "https://www.ifes.org/rss.xml", outlet: "IFES", outletCountry: null, outletClass: "dataset", minutes: 120, verify: "no" },
  { id: "idea-intl", label: "International IDEA", url: "https://www.idea.int/rss.xml", outlet: "International IDEA", outletCountry: null, outletClass: "dataset", minutes: 120, verify: "no" },
  { id: "freedom-forum", label: "Freedom Forum", url: "https://www.freedomforum.org/feed/", outlet: "Freedom Forum", outletCountry: null, outletClass: "dataset", minutes: 120, verify: "no" },
  { id: "euractiv", label: "Euractiv", url: "https://www.euractiv.com/feed/", outlet: "Euractiv", outletCountry: null, outletClass: "local_press", minutes: 20 },
];

export interface Mention {
  iso3: string;
  start: number;
  end: number;
}

/**
 * SPEC.md:22 — disputed names are not assigned to one country's polygon by
 * themselves. These spans are claimed before the country matchers run, so a
 * headline that only says "South China Sea" names no country (the "china"
 * inside it is swallowed), while "China claims the South China Sea" still
 * names China. A disputed name never yields a highlight of its own.
 */
export const DISPUTED: RegExp[] = [
  /\bsouth china sea\b/i,
  /\beast china sea\b/i,
  /\bkashmir\b/i,
  /\bjerusalem\b/i,
];

export const MATCHERS: { re: RegExp; iso3: string }[] = [
  { re: /\bsouth sudan\b/i, iso3: "SSD" },
  { re: /\bdemocratic republic of the congo|\bdr congo\b|\bdrc\b/i, iso3: "COD" },
  { re: /\bequatorial guinea\b/i, iso3: "GNQ" },
  { re: /\bpapua new guinea\b/i, iso3: "PNG" },
  { re: /\bguinea-bissau\b/i, iso3: "GNB" },
  { re: /\bburkina faso\b/i, iso3: "BFA" },
  { re: /\bsaudi arabia\b/i, iso3: "SAU" },
  { re: /\bunited arab emirates|\bu\.a\.e\.\b|\buae\b/i, iso3: "ARE" },
  { re: /\bunited states\b|\bu\.s\.\b|\busa\b/i, iso3: "USA" },
  { re: /\bunited kingdom\b|\bu\.k\.\b|\bbritain\b/i, iso3: "GBR" },
  { re: /\bnorth korea\b|\bdprk\b|\bpyongyang\b/i, iso3: "PRK" },
  { re: /\bsouth korea\b|\bseoul\b/i, iso3: "KOR" },
  { re: /\bsouth africa\b/i, iso3: "ZAF" },
  { re: /\bnew zealand\b/i, iso3: "NZL" },
  { re: /\bsri lanka\b/i, iso3: "LKA" },
  { re: /\bsierra leone\b/i, iso3: "SLE" },
  { re: /\bcosta rica\b/i, iso3: "CRI" },
  { re: /\bel salvador\b/i, iso3: "SLV" },
  { re: /\bdominican republic\b/i, iso3: "DOM" },
  { re: /\bbosnia(?: and herzegovina)?\b/i, iso3: "BIH" },
  { re: /\bnagorno-karabakh\b/i, iso3: "AZE" },
  { re: /\bsouth ossetia\b|\babkhazia\b|\btbilisi\b|\bgeorgian\b/i, iso3: "GEO" },
  { re: /\bwest bank\b|\bgaza\b/i, iso3: "PSE" },
  { re: /\bcôte d'ivoire|\bcote d'ivoire|\bivory coast\b/i, iso3: "CIV" },
  { re: /\bukraine\b|\bukrainian\b|\bkyiv\b|\bkiev\b|\bodesa\b|\bkharkiv\b/i, iso3: "UKR" },
  { re: /\brussia\b|\brussian\b|\bmoscow\b|\bkremlin\b/i, iso3: "RUS" },
  { re: /\btaiwan\b|\btaiwanese\b|\btaipei\b/i, iso3: "TWN" },
  { re: /\bchina\b|\bbeijing\b|\bchinese\b/i, iso3: "CHN" },
  { re: /\btürkiye\b|\bturkey\b|\bturkish\b|\bankara\b/i, iso3: "TUR" },
  { re: /\bisrael\b|\bisraeli\b/i, iso3: "ISR" },
  { re: /\biran\b|\biranian\b|\btehran\b/i, iso3: "IRN" },
  { re: /\biraq\b|\bbaghdad\b/i, iso3: "IRQ" },
  { re: /\bsyria\b|\bdamascus\b/i, iso3: "SYR" },
  { re: /\blebanon\b|\bbeirut\b/i, iso3: "LBN" },
  { re: /\byemen\b|\bsanaa\b|\bhouthi\b/i, iso3: "YEM" },
  { re: /\bsudan\b|\bkhartoum\b|\bdarfur\b/i, iso3: "SDN" },
  { re: /\bmali\b|\bbamako\b/i, iso3: "MLI" },
  { re: /\bniger\b|\bniamey\b/i, iso3: "NER" },
  { re: /\bnigeria\b|\blagos\b|\babuja\b/i, iso3: "NGA" },
  { re: /\bguinea\b/i, iso3: "GIN" },
  { re: /\bcongo\b/i, iso3: "COG" },
  { re: /\barmenia\b|\byerevan\b/i, iso3: "ARM" },
  { re: /\bazerbaijan\b|\bbaku\b/i, iso3: "AZE" },
  { re: /\bserbia\b|\bbelgrade\b/i, iso3: "SRB" },
  { re: /\bkosovo\b|\bpristina\b/i, iso3: "XKX" },
  { re: /\bmyanmar\b|\bburma\b/i, iso3: "MMR" },
  { re: /\bindia\b|\bnew delhi\b|\bindian\b/i, iso3: "IND" },
  { re: /\bpakistan\b|\bislamabad\b|\bpakistani\b/i, iso3: "PAK" },
  { re: /\bjapan\b|\btokyo\b/i, iso3: "JPN" },
  { re: /\bphilippines\b|\bmanila\b/i, iso3: "PHL" },
  { re: /\bvietnam\b|\bhanoi\b/i, iso3: "VNM" },
  { re: /\bnetherlands\b|\bdutch\b/i, iso3: "NLD" },
  { re: /\bgermany\b|\bberlin\b/i, iso3: "DEU" },
  { re: /\bfrance\b|\bparis\b/i, iso3: "FRA" },
  { re: /\bgreece\b|\bathens\b/i, iso3: "GRC" },
  { re: /\bpoland\b|\bwarsaw\b/i, iso3: "POL" },
  { re: /\begypt\b|\bcairo\b/i, iso3: "EGY" },
  { re: /\bsomalia\b|\bmogadishu\b/i, iso3: "SOM" },
  { re: /\bethiopia\b|\baddis\b/i, iso3: "ETH" },
  { re: /\blibya\b|\btripoli\b/i, iso3: "LBY" },
  { re: /\bjordan\b|\bamman\b/i, iso3: "JOR" },
  { re: /\bqatar\b|\bdoha\b/i, iso3: "QAT" },
  { re: /\bkuwait\b/i, iso3: "KWT" },
  { re: /\bbahrain\b/i, iso3: "BHR" },
  { re: /\boman\b|\bmuscat\b/i, iso3: "OMN" },
  { re: /\bafghanistan\b|\bkabul\b/i, iso3: "AFG" },
  { re: /\bvenezuela\b|\bcaracas\b/i, iso3: "VEN" },
  { re: /\bmexico\b|\bmexico city\b/i, iso3: "MEX" },
  { re: /\bcanada\b|\bottawa\b/i, iso3: "CAN" },
  { re: /\baustralia\b|\bcanberra\b/i, iso3: "AUS" },
  { re: /\bindonesia\b|\bjakarta\b/i, iso3: "IDN" },
  { re: /\bmalaysia\b|\bkuala lumpur\b/i, iso3: "MYS" },
  { re: /\bsingapore\b/i, iso3: "SGP" },
  { re: /\bthailand\b|\bbangkok\b/i, iso3: "THA" },
  { re: /\bbangladesh\b|\bdhaka\b/i, iso3: "BGD" },
  { re: /\bnepal\b|\bkathmandu\b/i, iso3: "NPL" },
  { re: /\bpanama\b/i, iso3: "PAN" },
  { re: /\bromania\b|\bbucharest\b/i, iso3: "ROU" },
  { re: /\bbulgaria\b|\bsofia\b/i, iso3: "BGR" },
  { re: /\bhungary\b|\bbudapest\b/i, iso3: "HUN" },
  { re: /\bspain\b|\bmadrid\b/i, iso3: "ESP" },
  { re: /\bitaly\b|\brome\b/i, iso3: "ITA" },
  { re: /\bsweden\b|\bstockholm\b/i, iso3: "SWE" },
  { re: /\bnorway\b|\boslo\b/i, iso3: "NOR" },
  { re: /\bfinland\b|\bhelsinki\b/i, iso3: "FIN" },
  { re: /\bestonia\b|\btallinn\b/i, iso3: "EST" },
  { re: /\blatvia\b|\briga\b/i, iso3: "LVA" },
  { re: /\blithuania\b|\bvilnius\b/i, iso3: "LTU" },
  { re: /\bmoldova\b|\bchisinau\b/i, iso3: "MDA" },
  { re: /\bbelarus\b|\bminsk\b/i, iso3: "BLR" },
  { re: /\bkazakhstan\b|\bastana\b/i, iso3: "KAZ" },
  { re: /\bchad\b|\bndjamena\b/i, iso3: "TCD" },
  { re: /\bmorocco\b|\brabat\b/i, iso3: "MAR" },
  { re: /\btunisia\b|\btunis\b/i, iso3: "TUN" },
  { re: /\balgeria\b|\balgiers\b/i, iso3: "DZA" },
  { re: /\bkenya\b|\bnairobi\b/i, iso3: "KEN" },
  { re: /\buganda\b|\bkampala\b/i, iso3: "UGA" },
  { re: /\brwanda\b|\bkigali\b/i, iso3: "RWA" },
  { re: /\bcuba\b|\bhavana\b/i, iso3: "CUB" },
  { re: /\bhaiti\b/i, iso3: "HTI" },
  { re: /\bcolombia\b|\bbogota\b/i, iso3: "COL" },
  { re: /\bbrazil\b|\bbrasilia\b/i, iso3: "BRA" },
];

export function mentionCountries(title: string): string[] {
  const disputed: { start: number; end: number }[] = [];
  for (const re of DISPUTED) {
    for (const hit of title.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))) {
      const start = hit.index ?? 0;
      disputed.push({ start, end: start + hit[0].length });
    }
  }
  const inDisputed = (start: number, end: number) =>
    disputed.some((span) => start >= span.start && end <= span.end);

  const found: Mention[] = [];
  for (const matcher of MATCHERS) {
    const flags = matcher.re.flags.includes("g") ? matcher.re.flags : `${matcher.re.flags}g`;
    const re = new RegExp(matcher.re.source, flags);
    for (const hit of title.matchAll(re)) {
      const start = hit.index ?? 0;
      const end = start + hit[0].length;
      if (inDisputed(start, end)) continue;
      found.push({ iso3: matcher.iso3, start, end });
    }
  }
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: Mention[] = [];
  for (const hit of found) {
    const inside = kept.some((other) => hit.start >= other.start && hit.end <= other.end);
    if (inside) continue;
    if (kept.some((other) => other.iso3 === hit.iso3)) continue;
    kept.push(hit);
  }
  return kept.map((hit) => hit.iso3);
}

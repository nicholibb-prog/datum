export interface Desk {
  id: string;
  name: string;
  definition: string;
  countries: string[];
  groups: RegExp[][];
}

export const DESKS: Desk[] = [
  {
    id: "ukraine_russia",
    name: "Ukraine–Russia",
    definition: "Armed force, ceasefires, and territorial reports between Ukraine and Russia.",
    countries: ["UKR", "RUS"],
    groups: [[/\b(Ukraine|Ukrainian|Kyiv|Kiev|Odesa|Kharkiv|Zaporizhzhia|Kherson|Donetsk|Luhansk|Crimea|Mariupol|Mykolaiv)\b/i], [/\b(Russia|Russian|Moscow|missile|drone|ceasefire|talks|negotiat|assault|killed|war|troops|attack|strike|shelling|fight)\b/i]],
  },
  {
    id: "levant_iran",
    name: "Levant–Iran",
    definition: "Strikes, ceasefires, and nuclear or sanctions reports involving Israel, the Palestinian territories, Lebanon, Syria, and Iran.",
    countries: ["ISR", "PSE", "LBN", "SYR", "IRN", "JOR"],
    groups: [[/\b(Gaza|West Bank|Hezbollah|Lebanon|Syria|Iran|Iranian|IRGC|Palestinian|Hamas|IDF)\b/i], [/\b(Israel|Israeli|missile|strike|nuclear|sanctions|talks|negotiat|war|attack|killed|dead|troops|ceasefire|airstrike)\b/i]],
  },
  {
    id: "red_sea_hormuz",
    name: "Red Sea and Hormuz",
    definition: "Commercial shipping and naval reports in the Red Sea, Bab el-Mandeb, and Hormuz.",
    countries: ["YEM", "SAU", "IRN", "DJI", "ERI", "OMN", "ARE"],
    groups: [[/\b(Red Sea|Bab el-Mandeb|Bab al-Mandab|Strait of Hormuz|Hormuz|Houthi)\b/i], [/\b(ship|tanker|vessel|missile|drone|navy|Iran|Iranian)\b/i]],
  },
  {
    id: "korea",
    name: "Korean peninsula",
    definition: "Missile, nuclear, drill, and sanctions reports on the Korean peninsula.",
    countries: ["PRK", "KOR"],
    groups: [[/\b(North Korea|DPRK|Pyongyang|South Korea)\b/i], [/\b(missile|nuclear|drill|sanctions|DMZ)\b/i]],
  },
  {
    id: "south_china_sea",
    name: "South China Sea",
    definition: "Naval and coast-guard reports in the South China Sea.",
    countries: ["CHN", "PHL", "VNM", "MYS", "BRN", "TWN"],
    groups: [[/\b(South China Sea|Spratly|Paracel|Scarborough)\b/i], [/\b(China|Philippines|Vietnam|navy|vessel|coast guard)\b/i]],
  },
  {
    id: "sahel",
    name: "Sahel",
    definition: "Military, junta, and armed-attack reports in Mali, Burkina Faso, and Niger.",
    countries: ["MLI", "BFA", "NER", "TCD", "MRT"],
    groups: [[/\b(Sahel|Mali|Burkina Faso|Niger)\b/i], [/\b(junta|military|attack|killed|army|coup)\b/i]],
  },
  {
    id: "caucasus",
    name: "Caucasus",
    definition: "Border, ceasefire, and armed-force reports in Armenia, Azerbaijan, and Georgia.",
    countries: ["ARM", "AZE", "GEO"],
    groups: [[/\b(Armenia|Azerbaijan|Nagorno-Karabakh|Abkhazia|South Ossetia)\b/i], [/\b(border|ceasefire|military|troops)\b/i]],
  },
  {
    id: "sudan",
    name: "Sudan",
    definition: "Armed-force and ceasefire reports in Sudan.",
    countries: ["SDN", "SSD", "TCD", "EGY"],
    groups: [[/\b(Sudan|Khartoum|Darfur|Rapid Support|RSF)\b/i], [/\b(army|attack|ceasefire|killed|military)\b/i]],
  },
  {
    id: "india_pakistan",
    name: "India–Pakistan",
    definition: "Strike, shelling, and ceasefire reports between India and Pakistan.",
    countries: ["IND", "PAK"],
    groups: [[/\b(India|Pakistan|Kashmir|Line of Control)\b/i], [/\b(strike|missile|shelling|troops|killed|ceasefire)\b/i]],
  },
  {
    id: "semiconductors",
    name: "Semiconductors",
    definition: "Export-control, entity-list, and license actions naming NVIDIA, TSMC, ASML, or semiconductors.",
    countries: ["USA", "TWN", "NLD", "CHN", "KOR", "JPN"],
    groups: [[/\b(NVIDIA|TSMC|ASML|semiconductor)\b/i], [/\b(export control|entity list|BIS|export licen[cs]e|chip)\b/i]],
  },
  {
    id: "turkey_nato_black_sea",
    name: "Turkey",
    definition: "NATO, Black Sea, and neighboring-force reports on Turkey.",
    countries: ["TUR", "GRC", "BGR", "ROU", "UKR", "RUS"],
    groups: [[/\b(Turkey|Türkiye|Turkish|Ankara)\b/i], [/\b(NATO|Black Sea|Greece|Syria|parliament|military)\b/i]],
  },
  {
    id: "taiwan_strait",
    name: "Taiwan Strait",
    definition: "Military and strait reports on Taiwan and China.",
    countries: ["TWN", "CHN", "USA", "JPN"],
    groups: [[/\b(Taiwan|Taiwanese|Taipei)\b/i], [/\b(China|Chinese|PLA|Taiwan Strait|drills|blockade|ADIZ)\b/i]],
  },
  {
    id: "energy_chokepoints",
    name: "Energy routes",
    definition: "Closures and attacks on Malacca, the Turkish straits, Panama, and named pipelines or LNG routes.",
    countries: ["MYS", "SGP", "IDN", "TUR", "PAN", "UKR", "RUS", "QAT"],
    groups: [[/\b(Strait of Malacca|Bosporus|Bosphorus|Panama Canal|Nord Stream|LNG)\b/i], [/\b(closure|outage|attack|halted|sabotage|shipping)\b/i]],
  },
  {
    id: "nuclear_treaties",
    name: "Nuclear treaties",
    definition: "IAEA, NPT, New START, enrichment, and warhead reports.",
    countries: ["IRN", "PRK", "RUS", "USA", "CHN", "FRA", "GBR"],
    groups: [[/\b(IAEA|New START|NPT|safeguards|enrichment|warhead)\b/i], [/\b(Iran|North Korea|Russia|inspect|nuclear|treaty)\b/i]],
  },
  {
    id: "balkans",
    name: "Balkans",
    definition: "Recognition, border, election, and force reports in the western Balkans.",
    countries: ["SRB", "XKX", "BIH", "MNE", "MKD", "ALB"],
    groups: [[/\b(Serbia|Kosovo|Bosnia|Republika Srpska)\b/i], [/\b(NATO|election|recognition|troops|border)\b/i]],
  },
  {
    id: "horn_africa",
    name: "Horn of Africa",
    definition: "Border, clash, and displacement reports in Ethiopia, Eritrea, and Somalia.",
    countries: ["ETH", "ERI", "SOM", "DJI"],
    groups: [[/\b(Ethiopia|Eritrea|Somalia|Tigray|Addis Ababa)\b/i], [/\b(border|clash|troops|attack|killed|military|displaced)\b/i]],
  },
  {
    id: "myanmar",
    name: "Myanmar",
    definition: "Military, airstrike, and junta reports on Myanmar.",
    countries: ["MMR", "BGD", "THA", "CHN"],
    groups: [[/\b(Myanmar|Burma|Rohingya|Arakan Army)\b/i], [/\b(military|airstrike|junta|ASEAN)\b/i]],
  },
  {
    id: "kushner_public",
    name: "Kushner, public role",
    definition: "Public diplomatic or business reports naming Jared Kushner with the Abraham Accords or Affinity Partners. No other personal names, no addresses, no private life.",
    countries: ["USA", "ISR", "PSE", "ARE", "BHR", "SAU", "MAR"],
    groups: [[/\bJared Kushner\b/i], [/\b(Abraham Accords|Affinity Partners|envoy|Gaza|Israel|diplomatic)\b/i]],
  },
];

export const SEAL_DESKS = new Set(["turkey_nato_black_sea", "kushner_public", "taiwan_strait", "semiconductors"]);

const BY_ID = new Map(DESKS.map((desk) => [desk.id, desk]));

export function deskById(id: string): Desk | undefined {
  return BY_ID.get(id);
}

export function matchDesks(title: string): string[] {
  const hits: string[] = [];
  for (const desk of DESKS) {
    if (desk.groups.every((group) => group.some((pattern) => pattern.test(title)))) hits.push(desk.id);
  }
  return hits;
}

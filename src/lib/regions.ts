const WEST_ASIA = new Set([
  "TUR", "SYR", "LBN", "ISR", "PSE", "JOR", "IRQ", "IRN", "SAU", "YEM", "OMN", "ARE", "QAT", "BHR", "KWT", "ARM", "AZE", "GEO", "CYP",
]);
const EUROPE = new Set([
  "GBR", "IRL", "FRA", "DEU", "NLD", "BEL", "LUX", "CHE", "AUT", "ITA", "ESP", "PRT", "NOR", "SWE", "DNK", "FIN", "ISL", "EST", "LVA", "LTU", "POL", "CZE", "SVK", "HUN", "ROU", "BGR", "GRC", "UKR", "BLR", "MDA", "RUS", "SRB", "XKX", "BIH", "MNE", "MKD", "ALB", "HRV", "SVN",
]);
const AFRICA = new Set([
  "DZA", "AGO", "BEN", "BWA", "BFA", "BDI", "CPV", "CMR", "CAF", "TCD", "COM", "COG", "COD", "CIV", "DJI", "EGY", "GNQ", "ERI", "SWZ", "ETH", "GAB", "GMB", "GHA", "GIN", "GNB", "KEN", "LSO", "LBR", "LBY", "MDG", "MWI", "MLI", "MRT", "MUS", "MAR", "MOZ", "NAM", "NER", "NGA", "RWA", "STP", "SEN", "SYC", "SLE", "SOM", "ZAF", "SSD", "SDN", "TZA", "TGO", "TUN", "UGA", "ZMB", "ZWE",
]);
const AMERICAS = new Set([
  "ATG", "ARG", "BHS", "BRB", "BLZ", "BOL", "BRA", "CAN", "CHL", "COL", "CRI", "CUB", "DMA", "DOM", "ECU", "SLV", "GRD", "GTM", "GUY", "HTI", "HND", "JAM", "MEX", "NIC", "PAN", "PRY", "PER", "KNA", "LCA", "VCT", "SUR", "TTO", "USA", "URY", "VEN",
]);
const OCEANIA = new Set(["AUS", "NZL", "FJI", "PNG", "SLB", "VUT", "WSM", "TON", "KIR", "NRU", "MHL", "FSM", "PLW", "NCL"]);
const POLAR = new Set(["ATA", "ATF"]);

const ASIA = new Set([
  "AFG", "BGD", "BTN", "BRN", "KHM", "CHN", "TLS", "IND", "IDN", "JPN", "KAZ", "PRK", "KOR", "KGZ", "LAO", "MYS", "MDV", "MNG", "MMR", "NPL", "PAK", "PHL", "SGP", "LKA", "TWN", "TJK", "THA", "TKM", "UZB", "VNM",
]);

export function regionOf(iso3: string | null | undefined): string | null {
  if (!iso3) return null;
  if (WEST_ASIA.has(iso3)) return "West Asia";
  if (EUROPE.has(iso3)) return "Europe";
  if (AFRICA.has(iso3)) return "Africa";
  if (AMERICAS.has(iso3)) return "Americas";
  if (OCEANIA.has(iso3)) return "Oceania";
  if (POLAR.has(iso3)) return "Polar";
  if (ASIA.has(iso3)) return "Asia";
  return null;
}

export const REGION_ORDER = ["Europe", "West Asia", "Asia", "Africa", "Americas", "Oceania", "Polar"];

const PAIRS = `
AF AFG AL ALB AG DZA AQ ASM AN AND AO AGO AV AIA AY ATA AC ATG AR ARG AM ARM AA ABW AS AUS AU AUT AJ AZE BF BHS BA BHR BG BGD BB BRB BO BLR BE BEL BH BLZ BN BEN BT BTN BL BOL BK BIH BC BWA BR BRA BX BRN BU BGR UV BFA BM MMR BY BDI CB KHM CM CMR CA CAN CV CPV CT CAF CD TCD CI CHL CH CHN KT CXR CO COL CN COM CF COG CG COD CS CRI IV CIV HR HRV CU CUB CY CYP EZ CZE DA DNK DJ DJI DO DMA DR DOM EC ECU EG EGY ES SLV EK GNQ ER ERI EN EST ET ETH FJ FJI FI FIN FR FRA GB GAB GG GEO GM DEU GH GHA GR GRC GJ GRD GT GTM GV GIN PU GNB GY GUY HA HTI HO HND HU HUN IC ISL IN IND ID IDN IR IRN IZ IRQ EI IRL IS ISR IT ITA JM JAM JA JPN JO JOR KZ KAZ KE KEN KN PRK KS KOR KU KWT KG KGZ LA LAO LE LBN LT LSO LG LVA LI LBR LY LBY LS LIE LH LTU LU LUX MA MDG MI MWI MY MYS ML MLI MT MLT MR MRT MP MUS MX MEX MD MDA MG MNG MJ MNE MO MAR MZ MOZ WA NAM NP NPL NL NLD NC NCL NZ NZL NU NIC NG NER NI NGA NO NOR MU OMN PK PAK PM PAN PP PNG PA PRY PE PER RP PHL PL POL PO PRT QA QAT RO ROU RS RUS RW RWA SA SAU SG SEN RI SRB SE SYC SL SLE SN SGP LO SVK SI SVN SO SOM SF ZAF OD SSD SP ESP CE LKA SU SDN NS SUR WZ SWZ SW SWE SZ CHE SY SYR TW TWN TI TJK TZ TZA TH THA TO TGO TN TON TD TTO TS TUN TU TUR TX TKM UG UGA UP UKR AE ARE UK GBR US USA UY URY UZ UZB VE VEN VM VNM YM YEM ZA ZMB ZI ZWE GZ PSE WE PSE KV XKX PG GUY
`.trim().split(/\s+/);

const FIPS_ISO3 = new Map<string, string>();
const FIPS_NAME = new Map<string, string>();

for (let i = 0; i < PAIRS.length - 1; i += 2) {
  const fips = PAIRS[i];
  const iso = PAIRS[i + 1];
  if (fips && iso) FIPS_ISO3.set(fips, iso);
}

const NAMES = `
AF Afghanistan AL Albania AG Algeria AO Angola AR Argentina AM Armenia AS Australia AU Austria AJ Azerbaijan
BG Bangladesh BO Belarus BE Belgium BN Benin BL Bolivia BK Bosnia BC Botswana BR Brazil BU Bulgaria UV Burkina BM Myanmar
CB Cambodia CM Cameroon CA Canada CD Chad CI Chile CH China CO Colombia CG Congo CS Costa IV Ivory HR Croatia CU Cuba CY Cyprus EZ Czech
DA Denmark DJ Djibouti EC Ecuador EG Egypt ER Eritrea ET Ethiopia FI Finland FR France GG Georgia GM Germany GH Ghana GR Greece GT Guatemala
HA Haiti HO Honduras HU Hungary IC Iceland IN India ID Indonesia IR Iran IZ Iraq EI Ireland IS Israel IT Italy JA Japan JO Jordan KZ Kazakhstan KE Kenya
KN Korea KS Korea KU Kuwait LA Laos LE Lebanon LY Libya LH Lithuania LU Luxembourg ML Mali MR Mauritania MX Mexico MD Moldova MO Morocco
MZ Mozambique WA Namibia NP Nepal NL Netherlands NZ Zealand NU Nicaragua NG Niger NI Nigeria NO Norway MU Oman PK Pakistan PM Panama PE Peru
RP Philippines PL Poland PO Portugal QA Qatar RO Romania RS Russia RW Rwanda SA Saudi SG Senegal RI Serbia SL Sierra SN Singapore SO Somalia
SF Africa OD Sudan SP Spain CE Lanka SU Sudan SW Sweden SZ Switzerland SY Syria TW Taiwan TI Tajikistan TZ Tanzania TH Thailand TS Tunisia TU Turkey
TX Turkmenistan UG Uganda UP Ukraine AE Emirates UK Kingdom US States UY Uruguay UZ Uzbekistan VE Venezuela VM Vietnam YM Yemen ZA Zambia ZI Zimbabwe
GZ Gaza WE Bank KV Kosovo
`.trim().split(/\s+/);

for (let i = 0; i < NAMES.length - 1; i += 2) {
  const fips = NAMES[i];
  const name = NAMES[i + 1];
  if (fips && name) FIPS_NAME.set(fips, name.toLowerCase());
}

const FULL: Record<string, string> = {
  CH: "china",
  RS: "russia",
  US: "united states",
  UK: "united kingdom",
  TU: "turkey",
  IS: "israel",
  IR: "iran",
  UP: "ukraine",
  SU: "sudan",
  TW: "taiwan",
  JA: "japan",
  KS: "korea",
  KN: "korea",
  GM: "germany",
  FR: "france",
  IN: "india",
  PK: "pakistan",
};

for (const [fips, name] of Object.entries(FULL)) FIPS_NAME.set(fips, name);

export function iso3FromFips(fips: string | null | undefined): string | null {
  if (!fips) return null;
  const code = fips.trim().toUpperCase();
  return FIPS_ISO3.get(code) ?? null;
}

export function fipsCountryName(fips: string | null | undefined): string | null {
  if (!fips) return null;
  return FIPS_NAME.get(fips.trim().toUpperCase()) ?? null;
}

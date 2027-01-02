import { matchDesks } from "@/lib/desks";
import { mentionCountries } from "@/lib/places";
import { REASON_GLOSS } from "@/lib/types";

const FATALITY =
  /\b(\d{1,6}|dozens|hundreds)\b.{0,40}\b(killed|kills|killing|dead|deaths|fatally|death toll|die|dies|died)\b|\b(killed|kills|killing|dead|deaths|fatally|death toll|die|dies|died)\b.{0,40}\b(\d{1,6}|dozens|hundreds)\b/i;
const CROSS =
  /\b(cross-border|across the border)\b.{0,40}\b(strike|attack|shelling|raid|incursion|missile|drone)\b/i;
const STRIKE = /\b(airstrike|air strike|missile strike|drone strike|shelling)\b/i;
const LEADERSHIP =
  /\b(president|prime minister|premier|chancellor|king|sultan|emir)\b.{0,50}\b(ousted|deposed|overthrown|resigns|resigned|steps down|removed from office|assassinated)\b|\b(ousted|deposed|overthrown|resigns|resigned|steps down|removed from office|assassinated)\b.{0,50}\b(president|prime minister|premier|chancellor|king|sultan|emir)\b/i;
const COUP = /\bmartial law\b|\bcoup( attempt)?\b|\bseizes power\b|\bmilitary (takeover|junta)\b/i;
const SANCTIONS =
  /\b(ofac sanctions|sanctions package|new sanctions|asset freeze)\b|\bsanctions?\b.{0,40}\b(imposes|imposed|announces|announced|adopts|designates|designated)\b|\bofac\b.{0,40}\bsanctions\b|\bsanctions\b.{0,40}\bofac\b/i;
const TERRITORY =
  /\b(captures|captured|seizes|seized|recaptures|withdraws from|cedes|annexes|annexation)\b.{0,40}\b(city|town|village|region|province|base|territory|district|oblast)\b/i;
const NUCLEAR =
  /\b(nuclear test|nuclear weapon|warhead|highly enriched|weapons-grade|plutonium|radiological (release|incident|leak)|uranium enrichment)\b/i;
const NUCLEAR_SKIP = /\bnuclear (option|family)\b/i;
const CHOKE_PLACE =
  /\b(strait of hormuz|hormuz|bab el-mandeb|bab al-mandab|suez canal|strait of malacca|bosporus|bosphorus|panama canal|taiwan strait)\b/i;
const CHOKE_EVENT = /\b(attack|attacked|seized|blocked|closure|closed|mines|mined|rerout|diverted|boarded|halted)\b/i;
const TREATY =
  /\b(withdraws from|ratifies|denounces)\b.{0,40}\b(treaty|accord|agreement)\b|\b(establishes|restores|severs|cuts|normalizes|normalises) diplomatic relations\b|\b(recognizes|recognises)\b.{0,30}\b(republic|state of|government)\b/i;
const EXPORT =
  /\b(export control|entity list|export privileges|export licen[cs]e|bureau of industry and security)\b/i;
const EXPORT_AND =
  /\b(semiconductor|nvidia|tsmc|asml)\b/i;
const EXPORT_VERB = /\b(restricts|restricted|ban|controls|rule)\b/i;
const HALT =
  /\b(circuit breaker|trading halt|trading suspended|suspends trading)\b/i;
const HALT_SCOPE = /\b(stock exchange|bourse|market-wide|all trading)\b/i;
// Same hazard vocabulary the rule classifier uses (classify.ts): a flood,
// wildfire, volcano, landslide or drought that kills people is as material as a
// quake, and GDACS carries all of them on the physical feeds.
const DISASTER = /\b(earthquake|tsunami|cyclone|hurricane|typhoon|flood|wildfire|volcano|landslide|drought)\b/i;
const EVAC =
  /\b(ordered departure|authori[sz]ed departure|do not travel|level 4)\b|\bembassy\b.{0,30}\b(closed|suspends operations|evacuation)\b/i;

export function reasonsFromTitle(title: string): string[] {
  const reasons: string[] = [];
  if (FATALITY.test(title)) reasons.push("reported_fatalities");
  if (CROSS.test(title) || (STRIKE.test(title) && mentionCountries(title).length >= 2)) {
    reasons.push("cross_border_strike");
  }
  if (LEADERSHIP.test(title)) reasons.push("leadership_removed");
  if (COUP.test(title)) reasons.push("coup_or_martial_law");
  if (SANCTIONS.test(title)) reasons.push("sanctions_package");
  if (TERRITORY.test(title)) reasons.push("territorial_control_claim");
  if (NUCLEAR.test(title) && !(NUCLEAR_SKIP.test(title) && !/\b(warhead|plutonium|enrichment|iaea|safeguards)\b/i.test(title))) {
    reasons.push("nuclear_or_radiological");
  }
  if (CHOKE_PLACE.test(title) && CHOKE_EVENT.test(title)) reasons.push("shipping_chokepoint");
  if (TREATY.test(title)) reasons.push("treaty_or_recognition_change");
  if (EXPORT.test(title) || (EXPORT_AND.test(title) && EXPORT_VERB.test(title))) {
    reasons.push("export_control_rule");
  }
  if (HALT.test(title) && HALT_SCOPE.test(title)) reasons.push("market_wide_halt");
  if (DISASTER.test(title) && FATALITY.test(title)) reasons.push("mass_casualty_disaster");
  if (EVAC.test(title)) reasons.push("evacuation_or_embassy_order");
  return reasons;
}

export function titleMatchesMaterial(title: string): boolean {
  return reasonsFromTitle(title).length > 0 || matchDesks(title).length > 0;
}

export function sealFacts(input: {
  reasons: string[];
  official: boolean;
  domainCount: number;
  dataset: boolean;
  mustSee: boolean;
}): string {
  if (input.reasons.length === 0) return "No material rule matched this title.";
  const rules = input.reasons.map((reason) => REASON_GLOSS[reason] ?? reason).join(". ");
  if (!input.mustSee) {
    const domains = `${input.domainCount} listed domain${input.domainCount === 1 ? "" : "s"}`;
    return `${rules}. ${domains}. A seal needs an official record, two listed domains, or a dataset alert.`;
  }
  const how = input.dataset ? "Dataset alert." : input.official ? "Official record." : `${input.domainCount} listed domains.`;
  return `${rules}. ${how} Marked must see.`;
}

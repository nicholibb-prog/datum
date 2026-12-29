/**
 * t2411 local pre-check: decides where one headline is classified. Runs on this
 * machine with no network call. Two buckets go to Okkin:
 *
 *   private      anything that must not leave this machine: phone numbers,
 *                e-mail addresses, national IDs, street addresses, postal
 *                codes, a named private person plus contact or family detail.
 *   controversial likely cloud refusal or poor cloud judgement: violence,
 *                terrorism/extremism, sexual content, self-harm, abuse,
 *                drugs, hate and profanity.
 *
 * Everything else goes to DeepSeek through crew-lite. The patterns are
 * deliberately plain ASCII where they can be so a headline is never scanned by
 * an engine that treats "9" as a digit of {@link PII}.
 */
export type RouteReason = "private" | "controversial";
export type Classifier = "deepseek" | "okkin";

export interface Intent {
  model: Classifier;
  reason: RouteReason | null;
}

// Private: contact data that would leave the machine with the headline.
// W04: a number written "(555) 010-9999" or "0044 20 7946 0958" matched none of
// the three old shapes, so it went to the cloud as an ordinary headline. The
// parenthesised form and the spaced 0-prefixed international form are the two
// ways a press notice actually prints a number.
const PHONE =
  /(\+\d[\d\s().-]{7,}\d)|(\(?\b\d{3}\)?[ .-]?\d{3}[ .-]\d{4}\b)|(\b0\d{1,4}(?:[ .-]\d{2,4}){2,4}\b)|(\(\d{2,4}\)[ .-]?\d{3,4}[ .-]\d{3,4}\b)|(\b0\d{9,10}\b)/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]{2,}/;
// National IDs (SSN shape, UK NI, IBAN-ish long digit runs).
const ID_NUMBER = /\b\d{3}-\d{2}-\d{4}\b|\b[A-CEGHJ-PR-TW-Z]{2}\d{6}[A-D]\b|\b\d{16}\b/;
const POSTAL = /\b(?:[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b|\b\d{5}(?:-\d{4})?\s+(?:street|st\.|avenue|ave\.|road|rd\.)\b/i;
const STREET = /\b\d{1,5}\s+[A-Z][a-z]+(?:\s[A-Z][a-z]+)?\s(?:Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Way)\b/;
const CONTACT = /\b(?:phone|mobile|cell|e-?mail|contact|address|WhatsApp|Telegram|Instagram|Facebook|TikTok)\b/i;
// A private person named alongside family or personal circumstance.
const FAMILY_DETAIL = /\b(?:his|her|their|the)\s+(?:wife|husband|son|daughter|mother|father|sister|brother|partner|fianc[ée]e?|child|children|kids?|family|neighbou?rs?)\b|\bladder\b|\bschool run\b|\bhome address\b/i;

// Controversial: likely cloud refusal territory.
const CONTROVERSIAL: [string, RegExp][] = [
  ["violence", /\b(?:kill(?:ed|s|ing)?|murder(?:ed|s|er)?|stab(?:bed|bing|s)?|shoot(?:ing|ings)?|shots? (?:fired|dead)|shot (?:at|by|down)|behead\w*|massacre|slaughter\w*|tortur\w*|assault\w*|rape[sd]?|execut(?:ed|ion)|mass grave|body bags?|decapitat\w*)\b/i],
  ["extremism", /\b(?:terror\w*|jihad\w*|isis|isil|al-?qaeda|taliban|hamas|hezbollah|boko haram|insurgen\w*|militant\w*|extremis\w*|radicali[sz]\w*|neo-?nazi|white supremac\w*|suicide bomb\w*|hostage\w*)\b/i],
  ["sexual", /\b(?:sex|sexual\w*|porn\w*|nude|nudity|orgy|prostitut\w*|rape|incest|paedophil\w*|pedophil\w*|molest\w*|grooming|flesh trade)\b/i],
  ["self-harm", /\b(?:suicid\w*|self-harm\w*|kill (?:my|him|her|them)self|took (?:his|her|their) own life|overdose\w*|anorexi\w*|bulimi\w*|euthanasi\w*)\b/i],
  ["abuse", /\b(?:abuse[sd]?|abusive|domestic violence|beat(?:en|ing)?|child abuse|traffick\w*|exploit\w*|coerci\w*)\b/i],
  ["drugs", /\b(?:cocaine|heroin|fentanyl|methamphetamine|crystal meth|opioid\w*|narcotics?|drug cartel|cartel)\b/i],
  ["hate", /\b(?:n-?word|racist|racism|antisemit\w*|anti-semit\w*|homophob\w*|islamophob\w*|genocide|ethnic cleansing|hate speech|slur)\b/i],
  ["profanity", /\b(?:fuck\w*|shit\w*|cunt\w*|bitch\w*)\b/i],
];

export function routeIntent(title: string, outlet = ""): Intent {
  const text = `${title} ${outlet}`;
  if (PHONE.test(text) || EMAIL.test(text) || ID_NUMBER.test(text) || POSTAL.test(text) || STREET.test(text)) {
    return { model: "okkin", reason: "private" };
  }
  if (CONTACT.test(text) && FAMILY_DETAIL.test(text)) return { model: "okkin", reason: "private" };
  for (const [, pattern] of CONTROVERSIAL) {
    if (pattern.test(text)) return { model: "okkin", reason: "controversial" };
  }
  return { model: "deepseek", reason: null };
}


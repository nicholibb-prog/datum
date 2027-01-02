/**
 * The privacy gate: headlines that carry contact details never leave this
 * machine. Everything on the way to a cloud model passes it. It is plain
 * pattern matching with no network call.
 *
 * Private means a phone number, an e-mail address, a national ID, a street or
 * postal address, or a named contact route beside family detail. A row it holds
 * back keeps its word-rule label, or is sorted by the local model when that one
 * is doing the work.
 *
 * War and terror news is not held back: it is what this desk is for. A model
 * that will not answer about one headline is handled row by row in the lane.
 */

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

/** True when the headline must stay on this machine. */
export function holdsPrivateDetail(title: string, outlet = ""): boolean {
  const text = `${title} ${outlet}`;
  if ([PHONE, EMAIL, ID_NUMBER, POSTAL, STREET].some((pattern) => pattern.test(text))) return true;
  return CONTACT.test(text) && FAMILY_DETAIL.test(text);
}

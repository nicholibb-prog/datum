/** Longest title the rail keeps. Longer rows are cut, not reflowed. */
const TITLE_MAX = 400;

/**
 * Feeds ship HTML entities in titles. Left encoded, the card reads
 * "It&#8217;s" or "Ukraine&nbsp;war" instead of the headline, so both the named
 * references and the numeric ones are decoded before the text is stored.
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201c",
  rdquo: "\u201d",
};

/**
 * Named and numeric references in one pattern, so the whole title is decoded
 * in a single pass. Chained replaces decoded twice: `&amp;lt;` became `&lt;`
 * on one pass and `<` on the next, turning text into markup that the tag
 * strip had already run past.
 */
const ENTITY = /&(?:#(x[0-9a-f]+|\d+)|([a-z0-9]+));/gi;

function decodeEntities(input: string): string {
  return input.replace(ENTITY, (whole: string, numeric?: string, named?: string) => {
    if (named) return NAMED_ENTITIES[named.toLowerCase()] ?? whole;
    if (!numeric) return whole;
    const code =
      numeric[0] === "x" || numeric[0] === "X" ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
    // A reference outside Unicode is left as written instead of throwing.
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
    return String.fromCodePoint(code);
  });
}

export function sanitizeTitle(input: string): string {
  const text = decodeEntities(input.replace(/<[^>]*>/g, ""))
    // Bidi overrides, embeddings, isolates and marks are invisible but reorder
    // the rest of the line: a title can be made to read as a sentence it never
    // said. Only the controls go; Arabic and Hebrew letters are untouched, and
    // the card sets dir="auto" so genuine RTL still reads right to left.
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= TITLE_MAX) return text;
  let cut = text.slice(0, TITLE_MAX);
  // A cut can land between the halves of an emoji; a lone surrogate renders as
  // a replacement glyph at the end of the card.
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

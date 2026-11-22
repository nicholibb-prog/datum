export const DEPTH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface DepthSubject {
  id: string;
  seenAt: string;
  mentionedIso3: string[];
  countryIso3: string | null;
  themes: string[];
  layer: string;
  officialAnchor?: boolean;
  /** t2397: Okkin or rule-fallback says the item is geopolitical. */
  triageGeo?: boolean;
}

/** t2397: model (Okkin) or rule-fallback geopolitical call on the item. */
export function triaged(subject: Pick<DepthSubject, "triageGeo">): boolean {
  return subject.triageGeo === true;
}

export function inDepthWindow(seenAt: string, now: number, windowMs = DEPTH_WINDOW_MS): boolean {
  const seen = Date.parse(seenAt);
  if (Number.isNaN(seen)) return false;
  const age = now - seen;
  return age >= 0 && age <= windowMs;
}

export function anchored(
  subject: Pick<DepthSubject, "mentionedIso3" | "countryIso3" | "themes"> & { officialAnchor?: boolean },
): boolean {
  return (
    subject.themes.length > 0 ||
    subject.mentionedIso3.length > 0 ||
    Boolean(subject.countryIso3) ||
    Boolean(subject.officialAnchor)
  );
}

export function sharesAnchor(
  left: Pick<DepthSubject, "id" | "mentionedIso3" | "countryIso3" | "themes"> & { officialAnchor?: boolean },
  right: Pick<DepthSubject, "id" | "mentionedIso3" | "countryIso3" | "themes"> & { officialAnchor?: boolean },
): boolean {
  if (left.officialAnchor && right.officialAnchor && left.id && left.id === right.id) return true;
  if (left.themes.some((theme) => right.themes.includes(theme))) return true;
  const codes = new Set(left.mentionedIso3);
  if (left.countryIso3) codes.add(left.countryIso3);
  if (codes.size === 0) return false;
  if (right.countryIso3 && codes.has(right.countryIso3)) return true;
  return right.mentionedIso3.some((code) => codes.has(code));
}

/** Items older than the depth window add nothing, including toward their own shell. */
export function depthCount(subject: DepthSubject, pool: DepthSubject[], now: number): number {
  if (!inDepthWindow(subject.seenAt, now) || !anchored(subject)) return 0;
  let count = 0;
  for (const item of pool) {
    if (!inDepthWindow(item.seenAt, now) || !anchored(item)) continue;
    if (!sharesAnchor(subject, item)) continue;
    count += 1;
  }
  return count;
}

export function depthPeers<T extends DepthSubject>(subject: T, pool: T[], now: number): T[] {
  if (!inDepthWindow(subject.seenAt, now) || !anchored(subject)) return [];
  return pool.filter(
    (item) =>
      item.id !== subject.id &&
      item.layer === subject.layer &&
      inDepthWindow(item.seenAt, now) &&
      anchored(item) &&
      sharesAnchor(subject, item),
  );
}

export function mustSeeTier(gate: boolean, subject: DepthSubject, pool: DepthSubject[], now: number): boolean {
  return gate && depthCount(subject, pool, now) >= 1;
}

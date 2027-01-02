import type { GeoEvent } from "@/lib/types";

/**
 * One story, the same fixed set of wires, one equal slot each. A wire that has
 * no matching headline is shown as silent. Names are feed outlets (feeds.ts), in
 * alphabetical order, so no wire is ranked.
 */
export const WIRES = [
  "AFP",
  "Al Jazeera",
  "Anadolu Agency",
  "Associated Press",
  "BBC News",
  "Deutsche Welle",
  "Reuters",
  "TASS",
  "Yonhap",
] as const;

export interface WireLine {
  title: string;
  url: string;
  seenAt: string;
}

export interface WireSlot {
  outlet: string;
  lines: WireLine[];
}

/** The side-by-side view of one story: each wire's own headline. A source without a title has the row's. */
export function wireBoard(event: Pick<GeoEvent, "title" | "sources">): { slots: WireSlot[]; carrying: number } {
  const slots = WIRES.map((outlet): WireSlot => {
    const lines: WireLine[] = [];
    for (const source of event.sources) {
      const title = source.title ?? event.title;
      if (source.outlet.trim() !== outlet || lines.some((line) => line.title === title)) continue;
      lines.push({ title, url: source.url, seenAt: source.seenAt });
    }
    return { outlet, lines };
  });
  return { slots, carrying: slots.filter((slot) => slot.lines.length > 0).length };
}

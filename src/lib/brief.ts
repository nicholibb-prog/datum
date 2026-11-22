export interface RailBrief {
  political: number;
  mustSee: number;
  countries: number;
}

export function railBrief(
  events: { layer: string; mustSee: boolean; mentionedIso3: string[]; countryIso3: string | null }[],
): RailBrief {
  const political = events.filter((event) => event.layer === "political");
  const countries = new Set<string>();
  for (const event of political) {
    for (const code of event.mentionedIso3) countries.add(code);
    if (event.countryIso3) countries.add(event.countryIso3);
  }
  return {
    political: political.length,
    mustSee: political.filter((event) => event.mustSee).length,
    countries: countries.size,
  };
}

export interface DepthBrief {
  peers: number;
  countries: string[];
  desks: string[];
  from: string | null;
  to: string | null;
  multi: number;
}

export function depthBrief(
  rows: {
    seenAt: string;
    mentionedIso3: string[];
    countryIso3: string | null;
    themes: string[];
    corroboration?: string;
  }[],
): DepthBrief {
  const countries = new Set<string>();
  const desks = new Set<string>();
  const times: number[] = [];
  let multi = 0;
  for (const row of rows) {
    for (const code of row.mentionedIso3) countries.add(code);
    if (row.countryIso3) countries.add(row.countryIso3);
    for (const theme of row.themes) desks.add(theme);
    const stamp = Date.parse(row.seenAt);
    if (!Number.isNaN(stamp)) times.push(stamp);
    if (row.corroboration === "multi") multi += 1;
  }
  times.sort((a, b) => a - b);
  return {
    peers: Math.max(0, rows.length - 1),
    countries: [...countries],
    desks: [...desks],
    from: times.length ? new Date(times[0]!).toISOString() : null,
    to: times.length ? new Date(times[times.length - 1]!).toISOString() : null,
    multi,
  };
}

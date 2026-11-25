/**
 * Stamps are formatted for every rail row on every rebuild, so the formatters
 * are built once per zone, not once per row: 826 `Intl.DateTimeFormat`
 * constructions per poll became two (item 90). `utc` is a single shared
 * instance because it never varies; local instances are cached by zone.
 */
const utcFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const localFormats = new Map<string, Intl.DateTimeFormat>();

function localFormat(zone: string): Intl.DateTimeFormat {
  let format = localFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    });
    localFormats.set(zone, format);
  }
  return format;
}

export function formatStamp(iso: string, zone: string): { utc: string; local: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { utc: "Time unknown", local: "" };
  const utc = `${utcFormat.format(date)} UTC`;
  // A zone the runtime rejects must not throw every row's stamp: fall back to
  // the UTC text, which is already correct and labelled.
  let local = "";
  try {
    local = localFormat(zone).format(date);
  } catch {
    local = "";
  }
  return { utc, local };
}

export function viewerZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

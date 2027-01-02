/**
 * The desk's view lived only in `useState`: a reload lost the desk, the filter
 * and the open nest, and Back unloaded the page instead of closing one shell
 * (items 101/102). These are the pure halves of putting it in the URL.
 *
 * The URL is `?desk=…&q=…&must=1&physical=1#nest=…`, and every value is parsed
 * defensively: a hand-edited or stale URL must paint the default desk, never
 * throw, and never open a shell whose row is gone.
 */
export type ViewShell =
  | { kind: "region"; region: string; focusIso?: string | null }
  | { kind: "country"; region: string; iso3: string; name: string }
  | { kind: "event"; id: string }
  | { kind: "depth"; id: string }
  | { kind: "sources"; id: string }
  | { kind: "wires"; id: string };

export interface ViewState {
  desk: string;
  query: string;
  mustOnly: boolean;
  physical: boolean;
}

export const DEFAULT_VIEW: ViewState = { desk: "all", query: "", mustOnly: false, physical: false };

/**
 * The URL is the only copy of the filter, so it is capped in one place. A longer
 * query would be written in full and silently cut to 200 on the next reload,
 * which changes the rows the desk shows without the operator touching anything.
 */
export const QUERY_MAX = 200;

/** Query string for the view, or "" for the default desk. */
export function viewSearch(view: ViewState, deskIds: string[] = []): string {
  const params = new URLSearchParams();
  if (view.desk !== "all" && (deskIds.length === 0 || deskIds.includes(view.desk))) params.set("desk", view.desk);
  if (view.query.trim()) params.set("q", view.query.trim().slice(0, QUERY_MAX));
  if (view.mustOnly) params.set("must", "1");
  if (view.physical) params.set("physical", "1");
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function parseViewSearch(search: string, deskIds: string[] = []): ViewState {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    return DEFAULT_VIEW;
  }
  const desk = params.get("desk") ?? "all";
  return {
    // Symmetric with viewSearch: with no list to check against, a desk in the
    // address bar is kept instead of being dropped on reload. Callers that pass
    // the desk list still get the defensive reset.
    desk: desk === "all" || deskIds.length === 0 || deskIds.includes(desk) ? desk : "all",
    query: (params.get("q") ?? "").slice(0, QUERY_MAX),
    mustOnly: params.get("must") === "1",
    physical: params.get("physical") === "1",
  };
}

/**
 * The address bar after a view change, or null when it already agrees. The
 * restore tick normalises the URL through here too, so the first keystroke is
 * written instead of being mistaken for the restore's own echo (W02b): the old
 * "skip the first effect" guard dropped it whenever the page loaded bare.
 */
export function viewUrl(pathname: string, search: string, hash: string, view: ViewState, deskIds: string[] = []): string | null {
  const next = viewSearch(view, deskIds);
  const current = search === "?" ? "" : search;
  if (current === next) return null;
  return `${pathname}${next}${hash}`;
}

/**
 * Escape in the filter clears it and stops there. An empty filter returns null so
 * Escape falls through to the open shell, which is the only other thing Escape
 * means on this screen.
 */
export function viewAfterEscape(view: ViewState): ViewState | null {
  if (view.query === "") return null;
  return { ...view, query: "" };
}

/**
 * A desk chip is a toggle button (`aria-pressed`): pressing the pressed chip has
 * to release it back to all desks, or the pressed state can never be turned off
 * from the chip itself.
 */
export function nextDesk(current: string, id: string): string {
  return current === id ? "all" : id;
}

/** `#nest=<encoded JSON>`; "" when no shell is open. */
export function stackHash(stack: ViewShell[]): string {
  if (stack.length === 0) return "";
  try {
    return `#nest=${encodeURIComponent(JSON.stringify(stack))}`;
  } catch {
    return "";
  }
}

function shellOf(value: unknown): ViewShell | null {
  if (!value || typeof value !== "object") return null;
  const shell = value as Record<string, unknown>;
  const text = (key: string): string | null => (typeof shell[key] === "string" && (shell[key] as string).length > 0 ? (shell[key] as string) : null);
  switch (shell.kind) {
    case "region": {
      const region = text("region");
      if (!region) return null;
      const focus = text("focusIso");
      return { kind: "region", region, focusIso: focus };
    }
    case "country": {
      const region = text("region");
      const iso3 = text("iso3");
      const name = text("name");
      return region && iso3 && name ? { kind: "country", region, iso3, name } : null;
    }
    case "event":
    case "depth":
    case "sources":
    case "wires": {
      const id = text("id");
      return id ? { kind: shell.kind, id } : null;
    }
    default:
      return null;
  }
}

/**
 * Restores a stack from the hash. A shell whose row no longer exists would open
 * an empty record, so it (and everything it sealed) is dropped (item 102).
 */
export function parseStackHash(hash: string, known: Set<string>, max = 6): ViewShell[] {
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!text.startsWith("nest=")) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(text.slice("nest=".length)));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const stack: ViewShell[] = [];
  for (const raw of parsed.slice(0, max)) {
    const shell = shellOf(raw);
    if (!shell) return [];
    if ((shell.kind === "event" || shell.kind === "depth" || shell.kind === "sources" || shell.kind === "wires") && !known.has(shell.id)) {
      // Behind a dead id the rest of the stack has nothing to sit on.
      break;
    }
    stack.push(shell);
  }
  // A record shell cannot be the bottom of the stack; drop a leading orphan.
  while (stack.length > 0 && (stack[0].kind === "event" || stack[0].kind === "depth" || stack[0].kind === "sources" || stack[0].kind === "wires")) stack.shift();
  return stack;
}

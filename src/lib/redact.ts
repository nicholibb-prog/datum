/**
 * Item 176: feed URLs, upstream errors and row URLs reach the journal, the
 * drop log and `console.error`. A URL can carry credentials in its userinfo or
 * an auth value in its query string, and a proxy error can quote a request
 * header. Nothing has to be secret today for the log to be wrong tomorrow, so
 * every one of those paths goes through these helpers.
 *
 * The rule is conservative on purpose: it masks values, never the shape of the
 * URL, so an operator can still tell which feed failed.
 */
const SECRET_NAMES =
  "token|key|api[-_]?key|secret|password|passwd|pwd|auth|authorization|access[-_]?token|refresh[-_]?token|sig|signature|session|sessionid|sid|cookie|credential";
const SECRET_PARAM = new RegExp(`^(?:${SECRET_NAMES})$`, "i");
const SECRET_IN_QUERY = new RegExp(`([?&](?:${SECRET_NAMES})=)[^&#\\s]*`, "gi");
const URL_IN_TEXT = /https?:\/\/[^\s"'<>`]+/gi;
const BEARER = /(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/-]{6,}=*/gi;
const AUTH_HEADER = /(\b(?:x-[\w-]*(?:token|key)|authorization|proxy-authorization|cookie)\b\s*[:=]\s*)\S+/gi;

/** An Anthropic key, wherever it turns up and however it is quoted. */
const ANTHROPIC_KEY = /sk-ant-[\w-]+/g;

export const MASK = "***";

/** One URL: mask userinfo and auth-shaped query values. Never throws. */
export function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.username || url.password) {
      url.username = MASK;
      url.password = "";
    }
    for (const name of [...url.searchParams.keys()]) {
      if (SECRET_PARAM.test(name)) url.searchParams.set(name, MASK);
    }
    return url.toString();
  } catch {
    // Not a parseable URL: textual pass, so a malformed value cannot walk
    // through unmasked.
    return value.replace(/(\/\/)[^/@\s]+:[^/@\s]*@/g, `$1${MASK}@`).replace(SECRET_IN_QUERY, `$1${MASK}`);
  }
}

/** Free text that may contain URLs, bearer values or auth headers. */
export function redactText(value: string): string {
  return value
    .replace(URL_IN_TEXT, (match) => redactUrl(match))
    .replace(ANTHROPIC_KEY, `sk-ant-${MASK}`)
    .replace(BEARER, `$1${MASK}`)
    .replace(AUTH_HEADER, `$1${MASK}`);
}

/** An unknown thrown value, reduced to one safe line. */
export function redactError(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return redactText(text);
}

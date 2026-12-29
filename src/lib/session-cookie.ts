import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const cache = new Map<string, string>();

/**
 * Item 170/171: the signing key lives outside the project tree, so a backup,
 * a tarball or a careless `git add` of the checkout cannot carry it. The old
 * in-project path stays readable for a one-time migration (see below).
 */
export function defaultSessionSecretPath(cwd = process.cwd(), env: Record<string, string | undefined> = process.env): string {
  const state = (env.XDG_STATE_HOME ?? "").trim() || (homedir() ? join(homedir(), ".local", "state") : "");
  return state ? join(state, "datum", "session-secret") : join(cwd, "data", "session-secret");
}

/**
 * Item 170: compare digests, not the strings. `timingSafeEqual` throws on a
 * length mismatch, and leaking that early return tells an attacker the length
 * of the token. Hashing both sides first makes the comparison constant-length.
 */
export function safeEqual(left: string, right: string): boolean {
  const a = createHash("sha256").update(left.slice(0, 512)).digest();
  const b = createHash("sha256").update(right.slice(0, 512)).digest();
  return timingSafeEqual(a, b);
}

/** Reads SESSION_SECRET, or creates a 0600 file. The value is never logged. */
export function loadSessionSecret(options?: { env?: Record<string, string | undefined>; filePath?: string }): string {
  const env = options?.env ?? process.env;
  const fromEnv = (env.SESSION_SECRET ?? "").trim();
  if (fromEnv) return fromEnv;
  const filePath = options?.filePath ?? defaultSessionSecretPath(process.cwd(), env);
  // Item 171: a key still sitting in the project tree is copied out, never
  // deleted, and the warning names the path only.
  if (!options?.filePath && !existsSync(filePath)) {
    const legacy = join(process.cwd(), "data", "session-secret");
    if (existsSync(legacy)) {
      try {
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        copyFileSync(legacy, filePath);
        chmodSync(filePath, 0o600);
        console.warn(`datum: session key moved from ${legacy} to ${filePath}; the old copy can be deleted`);
      } catch {
        /* fall through: the legacy path is read below */
      }
    }
  }
  const hit = cache.get(filePath);
  if (hit) return hit;
  try {
    const existing = readFileSync(filePath, "utf8").trim();
    if (existing) {
      chmodSync(filePath, 0o600);
      cache.set(filePath, existing);
      return existing;
    }
  } catch {
    /* missing file */
  }
  const secret = randomBytes(32).toString("base64url");
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(filePath, `${secret}\n`, { mode: 0o600, flag: "wx" });
  } catch {
    const existing = readFileSync(filePath, "utf8").trim();
    if (!existing) throw new Error("Could not store the session signing key");
    chmodSync(filePath, 0o600);
    cache.set(filePath, existing);
    return existing;
  }
  chmodSync(filePath, 0o600);
  try {
    chmodSync(dirname(filePath), 0o700);
  } catch {
    /* directory mode is best-effort when the parent is shared */
  }
  cache.set(filePath, secret);
  return secret;
}

/** Binds a cookie to the token that minted it, as a hash (never the token). */
function fingerprint(secret: string, token: string): string {
  return createHmac("sha256", secret).update(`datum-fp:${token}`).digest("base64url");
}

export function signSession(secret: string, now = Date.now(), ttlMs = 30 * 24 * 60 * 60 * 1000, dashToken?: string): string {
  if (!secret) throw new Error("Missing session signing key");
  const token = (dashToken ?? "").trim();
  const body: Record<string, unknown> = { v: 1, exp: now + ttlMs };
  if (token) body.fp = fingerprint(secret, token);
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(secret: string, token: string, now = Date.now(), dashToken?: string): boolean {
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const payload = parts[0] ?? "";
  const sig = parts[1] ?? "";
  if (!payload || !sig) return false;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return false;
  try {
    const body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      v?: unknown;
      exp?: unknown;
      fp?: unknown;
    };
    if (body.v !== 1 || typeof body.exp !== "number") return false;
    // Item 77: a rotated DASH_TOKEN invalidates every cookie it did not mint.
    const expected = (dashToken ?? "").trim();
    if (expected) {
      if (typeof body.fp !== "string" || !safeEqual(body.fp, fingerprint(secret, expected))) return false;
    }
    return body.exp > now;
  } catch {
    return false;
  }
}

/**
 * G17 token matrix: one credential decision, used by the proxy and by the
 * health route's detail gate.
 *
 * Fail-closed rule: every credential that is presented must be valid. A
 * present-but-wrong `x-datum-token` header does not fall through to a valid
 * cookie, and a stale cookie alongside the right header still refuses —
 * "one of your two credentials is wrong" must never read as "you are in".
 * An absent or empty header leaves the cookie as the only credential. The
 * header value is compared raw (no trim), so `" token "` and `"   "` are
 * rejected rather than normalised into a match.
 */
export function credentialsAccepted(input: {
  dashToken?: string;
  cookie?: string;
  header?: string;
  sessionSecret?: string;
  now?: number;
}): boolean {
  const token = (input.dashToken ?? "").trim();
  // No DASH_TOKEN configured is the documented local open desk (SPEC.md:53).
  if (!token) return true;
  const header = input.header;
  const headerPresent = header !== undefined && header !== "";
  const cookiePresent = Boolean(input.cookie);
  if (!headerPresent && !cookiePresent) return false;
  if (headerPresent && !safeEqual(header, token)) return false;
  if (cookiePresent) {
    if (!input.sessionSecret) return false;
    if (!verifySession(input.sessionSecret, input.cookie ?? "", input.now ?? Date.now(), token)) return false;
  }
  return true;
}

export function requestAllowed(input: {
  dashToken: string | undefined;
  pathname: string;
  cookie: string | undefined;
  header: string | undefined;
  sessionSecret: string | undefined;
  now?: number;
}): "open" | "ok" | "locked" {
  const token = (input.dashToken ?? "").trim();
  if (!token) return "open";
  if (input.pathname === "/unlock" || input.pathname === "/api/session") return "open";
  // Item 181: the supervisor's liveness probe is loopback-only and must never
  // be answered with a 401 (that reads as "up" but proves nothing). The route
  // itself decides how much of the body a caller may see (R-05).
  if (input.pathname === "/api/health") return "open";
  return credentialsAccepted(input) ? "ok" : "locked";
}

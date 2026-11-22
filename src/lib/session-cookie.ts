import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const cache = new Map<string, string>();

export function defaultSessionSecretPath(cwd = process.cwd()): string {
  return join(cwd, "data", "session-secret");
}

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) {
    if (a.length > 0) timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

/** Reads SESSION_SECRET, or creates a 0600 file. The value is never logged. */
export function loadSessionSecret(options?: { env?: Record<string, string | undefined>; filePath?: string }): string {
  const env = options?.env ?? process.env;
  const fromEnv = (env.SESSION_SECRET ?? "").trim();
  if (fromEnv) return fromEnv;
  const filePath = options?.filePath ?? defaultSessionSecretPath();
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

export function signSession(secret: string, now = Date.now(), ttlMs = 30 * 24 * 60 * 60 * 1000): string {
  if (!secret) throw new Error("Missing session signing key");
  const payload = Buffer.from(JSON.stringify({ v: 1, exp: now + ttlMs }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(secret: string, token: string, now = Date.now()): boolean {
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
    const body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { v?: unknown; exp?: unknown };
    if (body.v !== 1 || typeof body.exp !== "number") return false;
    return body.exp > now;
  } catch {
    return false;
  }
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
  // be answered with a 401 (that reads as "up" but proves nothing).
  if (input.pathname === "/api/health") return "open";
  if (input.header && safeEqual(input.header, token)) return "ok";
  if (input.cookie && input.sessionSecret && verifySession(input.sessionSecret, input.cookie, input.now ?? Date.now())) {
    return "ok";
  }
  return "locked";
}

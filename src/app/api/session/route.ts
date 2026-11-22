import { NextResponse } from "next/server";

import { sameOriginRequest } from "@/lib/same-origin";
import { loadSessionSecret, safeEqual, signSession } from "@/lib/session-cookie";

/** Same answer whatever went wrong: never tell a caller which check failed. */
const REJECTED = { error: "The token did not match." };

/**
 * Item 169: five attempts a minute. A single local operator typing a token
 * needs one or two; a script guessing needs this to be pointless.
 */
const ATTEMPT_LIMIT = 5;
const ATTEMPT_WINDOW_MS = 60_000;
const attempts = new Map<string, number[]>();

function clientKey(request: Request): string {
  const forwarded = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "loopback";
}

function underLimit(key: string, now: number): boolean {
  const recent = (attempts.get(key) ?? []).filter((at) => now - at < ATTEMPT_WINDOW_MS);
  if (recent.length >= ATTEMPT_LIMIT) {
    attempts.set(key, recent);
    return false;
  }
  recent.push(now);
  attempts.set(key, recent);
  return true;
}

/** Item 180: only the desk's own page may mint a cookie. */
function originOk(request: Request): boolean {
  const port = new URL(request.url).port || "80";
  // Item 174: with DASH_TOKEN set, a browser page always sends Sec-Fetch-Site,
  // so a request without it is not the desk's own page.
  return sameOriginRequest(request.headers, port, Boolean((process.env.DASH_TOKEN ?? "").trim()));
}

/** Item 173: mark the cookie Secure behind TLS, not only under NODE_ENV. */
function isHttps(request: Request): boolean {
  const proto = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

export async function POST(request: Request) {
  const configured = (process.env.DASH_TOKEN ?? "").trim();
  if (!configured) return NextResponse.json({ ok: true, mode: "local" });
  if (!originOk(request)) return NextResponse.json(REJECTED, { status: 401 });
  const key = clientKey(request);
  const now = Date.now();
  if (!underLimit(key, now)) {
    console.error(`datum unlock rejected: ${ATTEMPT_LIMIT} attempts in ${ATTEMPT_WINDOW_MS / 1000}s`);
    return NextResponse.json({ error: "Too many attempts. Wait a minute." }, { status: 429, headers: { "retry-after": "60" } });
  }
  const body = (await request.json().catch(() => null)) as { token?: string } | null;
  const given = body?.token ?? "";
  if (!safeEqual(given, configured)) {
    return NextResponse.json(REJECTED, { status: 401 });
  }
  attempts.delete(key);
  const host = (request.headers.get("host") ?? "").toLowerCase();
  const loopback = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
  if (!loopback && !isHttps(request) && process.env.NODE_ENV === "production") {
    console.warn(`datum: minting a session cookie over http for ${host}; use https or the loopback bind`);
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set("datum_session", signSession(loadSessionSecret(), Date.now(), undefined, configured), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" || isHttps(request),
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return response;
}

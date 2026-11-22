import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { buildCsp, createNonce, NONCE_HEADER } from "@/lib/csp";
import { loadSessionSecret, requestAllowed } from "@/lib/session-cookie";

export function proxy(request: NextRequest) {
  // Item 172: the nonce must be on the *request* header before the page
  // renders -- Next reads it there and stamps every script tag it emits. The
  // identical value goes on the response, which is what the browser enforces.
  const nonce = createNonce();
  const policy = buildCsp(nonce, process.env.NODE_ENV !== "production");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("content-security-policy", policy);
  requestHeaders.set(NONCE_HEADER, nonce);
  const withCsp = (response: NextResponse): NextResponse => {
    response.headers.set("content-security-policy", policy);
    return response;
  };

  let sessionSecret: string | undefined;
  try {
    sessionSecret = loadSessionSecret();
  } catch {
    sessionSecret = (process.env.SESSION_SECRET ?? "").trim() || undefined;
  }
  const decision = requestAllowed({
    dashToken: process.env.DASH_TOKEN,
    pathname: request.nextUrl.pathname,
    cookie: request.cookies.get("datum_session")?.value,
    header: request.headers.get("x-datum-token") ?? undefined,
    sessionSecret,
  });
  if (decision === "open" || decision === "ok") {
    return withCsp(NextResponse.next({ request: { headers: requestHeaders } }));
  }
  const path = request.nextUrl.pathname;
  if (path.startsWith("/api/")) {
    return withCsp(NextResponse.json({ error: "locked" }, { status: 401 }));
  }
  const url = request.nextUrl.clone();
  url.pathname = "/unlock";
  return withCsp(NextResponse.redirect(url));
}

export const config = {
  // Item 84: extension-bearing paths are static assets here (no page or API
  // route has a dot), so they skip the session check instead of paying for it.
  // Next parses this statically, so it must stay a literal; the same string is
  // asserted against `PROXY_MATCHER` in `src/lib/proxy-matcher.test.ts`.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.[^/]+$).*)"],
};

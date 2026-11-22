import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { PROXY_MATCHER } from "@/lib/proxy-matcher";
import { loadSessionSecret, requestAllowed } from "@/lib/session-cookie";

export function proxy(request: NextRequest) {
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
  if (decision === "open" || decision === "ok") return NextResponse.next();
  const path = request.nextUrl.pathname;
  if (path.startsWith("/api/")) {
    return NextResponse.json({ error: "locked" }, { status: 401 });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/unlock";
  return NextResponse.redirect(url);
}

export const config = {
  // Item 84: extension-bearing paths are static assets here (no page or API
  // route has a dot), so they skip the session check instead of paying for it.
  matcher: [PROXY_MATCHER],
};

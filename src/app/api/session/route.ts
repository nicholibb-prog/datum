import { NextResponse } from "next/server";

import { loadSessionSecret, safeEqual, signSession } from "@/lib/session-cookie";

export async function POST(request: Request) {
  const configured = (process.env.DASH_TOKEN ?? "").trim();
  if (!configured) return NextResponse.json({ ok: true, mode: "local" });
  const body = (await request.json().catch(() => null)) as { token?: string } | null;
  const given = body?.token ?? "";
  if (!safeEqual(given, configured)) {
    return NextResponse.json({ error: "The token did not match." }, { status: 401 });
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set("datum_session", signSession(loadSessionSecret()), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return response;
}

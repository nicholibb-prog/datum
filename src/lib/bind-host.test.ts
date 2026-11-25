import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { resolveBindHost } from "@/lib/bind-host";
import { requestAllowed, signSession } from "@/lib/session-cookie";

describe("bind host and desk token", () => {
  it("binds 127.0.0.1 and stays open when DASH_TOKEN is unset", () => {
    expect(resolveBindHost({})).toBe("127.0.0.1");
    expect(resolveBindHost({ BIND_HOST: "0.0.0.0" })).toBe("127.0.0.1");
    expect(resolveBindHost({ DASH_TOKEN: "   ", BIND_HOST: "0.0.0.0" })).toBe("127.0.0.1");
    expect(requestAllowed({ dashToken: undefined, pathname: "/", cookie: undefined, header: undefined, sessionSecret: undefined })).toBe(
      "open",
    );
  });

  it("keeps loopback unless a token allows a non-loopback bind, and then requires the token", () => {
    // Non-loopback is refused until a token is set. The default, and any
    // loopback name, stays put. A token does not by itself leave loopback.
    expect(resolveBindHost({ DASH_TOKEN: "desk-token" })).toBe("127.0.0.1");
    expect(resolveBindHost({ DASH_TOKEN: "desk-token", BIND_HOST: "localhost" })).toBe("localhost");
    expect(resolveBindHost({ BIND_HOST: "::1" })).toBe("::1");
    expect(resolveBindHost({ DASH_TOKEN: "desk-token", BIND_HOST: "0.0.0.0" })).toBe("0.0.0.0");
    expect(resolveBindHost({ DASH_TOKEN: "desk-token", BIND_HOST: "10.0.0.8" })).toBe("10.0.0.8");
    const now = Date.parse("2026-11-09T00:00:00.000Z");
    const secret = "test-only-session-secret";
    const locked = requestAllowed({
      dashToken: "desk-token",
      pathname: "/",
      cookie: "desk-token",
      header: undefined,
      sessionSecret: secret,
      now,
    });
    expect(locked).toBe("locked");
    const header = requestAllowed({
      dashToken: "desk-token",
      pathname: "/api/events",
      cookie: undefined,
      header: "desk-token",
      sessionSecret: secret,
      now,
    });
    expect(header).toBe("ok");
    const signed = requestAllowed({
      dashToken: "desk-token",
      pathname: "/",
      cookie: signSession(secret, now, undefined, "desk-token"),
      header: undefined,
      sessionSecret: secret,
      now,
    });
    expect(signed).toBe("ok");
    // Item 77: a cookie minted without the token cannot pass once one is set.
    const unbound = requestAllowed({
      dashToken: "desk-token",
      pathname: "/",
      cookie: signSession(secret, now),
      header: undefined,
      sessionSecret: secret,
      now,
    });
    expect(unbound).toBe("locked");
  });

  it("lets the supervisor's health probe through even when locked (item 181)", () => {
    const decision = requestAllowed({
      dashToken: "desk-token",
      pathname: "/api/health",
      cookie: undefined,
      header: undefined,
      sessionSecret: "test-only-session-secret",
    });
    expect(decision).toBe("open");
  });

  it("does not hard-code a public bind in the dev or start scripts", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.dev).not.toContain("0.0.0.0");
    expect(pkg.scripts.start).not.toContain("0.0.0.0");
    expect(pkg.scripts.dev).toContain("scripts/next-bind.mjs");
    const launcher = readFileSync(new URL("../../scripts/next-bind.mjs", import.meta.url), "utf8");
    expect(launcher).toContain("resolveBindHost");
    expect(launcher).toContain("--hostname");
  });
});

import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defaultSessionSecretPath, loadSessionSecret, safeEqual, signSession, verifySession } from "@/lib/session-cookie";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "datum-session-"));
  dirs.push(dir);
  return join(dir, "session-secret");
}

describe("HMAC session cookie", () => {
  it("signs and verifies a cookie that is not the raw token", () => {
    const secret = "test-only-session-secret";
    const now = Date.parse("2026-11-09T00:00:00.000Z");
    const cookie = signSession(secret, now);
    expect(cookie.includes(secret)).toBe(false);
    expect(cookie).not.toBe("desk-token");
    expect(verifySession(secret, cookie, now)).toBe(true);
    expect(verifySession(secret, `${cookie}x`, now)).toBe(false);
    expect(verifySession("other-test-secret", cookie, now)).toBe(false);
    expect(verifySession(secret, cookie, now + 31 * 24 * 60 * 60 * 1000)).toBe(false);
  });

  it("creates a mode 0600 key file when SESSION_SECRET is missing and does not log it", () => {
    const filePath = scratch();
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((part) => String(part)).join(" "));
      }),
    );
    const previous = process.umask(0o022);
    let first = "";
    try {
      first = loadSessionSecret({ env: {}, filePath });
      expect(statSync(filePath).mode & 0o777).toBe(0o600);
      const second = loadSessionSecret({ env: {}, filePath });
      expect(second === first).toBe(true);
      expect(logs.some((line) => line.includes(first))).toBe(false);
    } finally {
      process.umask(previous);
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("tightens an existing key file to 0600 and prefers SESSION_SECRET from the environment", () => {
    const filePath = scratch();
    writeFileSync(filePath, "file-test-key\n", { mode: 0o644 });
    const fromFile = loadSessionSecret({ env: {}, filePath });
    expect(fromFile).toBe("file-test-key");
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    const missing = join(scratch(), "absent");
    expect(loadSessionSecret({ env: { SESSION_SECRET: "env-test-key" }, filePath: missing })).toBe("env-test-key");
    expect(() => readFileSync(missing, "utf8")).toThrow();
  });
});

describe("session key placement and cookie binding (items 170/171/77)", () => {
  it("compares digests so a length difference is not observable", () => {
    expect(safeEqual("same-value", "same-value")).toBe(true);
    expect(safeEqual("short", "a-much-longer-value")).toBe(false);
    expect(safeEqual("same-len-a", "same-len-b")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });

  it("defaults the key to the XDG state dir, outside the project tree", () => {
    const path = defaultSessionSecretPath("/srv/datum", { XDG_STATE_HOME: "/var/state" });
    expect(path).toBe("/var/state/datum/session-secret");
    expect(path.startsWith("/srv/datum")).toBe(false);
    const home = defaultSessionSecretPath("/srv/datum", {});
    expect(home.endsWith("/.local/state/datum/session-secret")).toBe(true);
    expect(home.startsWith("/srv/datum")).toBe(false);
  });

  it("copies a legacy in-project key out and warns with the path only", () => {
    const root = mkdtempSync(join(tmpdir(), "datum-legacy-"));
    dirs.push(root);
    const legacy = join(root, "data", "session-secret");
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(legacy, "legacy-test-key\n", { mode: 0o600 });
    const logs: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(" "));
    });
    const cwd = process.cwd();
    try {
      process.chdir(root);
      delete process.env.SESSION_SECRET;
      const key = loadSessionSecret({ env: { XDG_STATE_HOME: join(root, "state") } });
      expect(key).toBe("legacy-test-key");
      const moved = join(root, "state", "datum", "session-secret");
      expect(readFileSync(moved, "utf8").trim()).toBe("legacy-test-key");
      expect(statSync(moved).mode & 0o777).toBe(0o600);
      expect(logs.join("\n")).toContain(moved);
      expect(logs.join("\n")).not.toContain("legacy-test-key");
    } finally {
      process.chdir(cwd);
      spy.mockRestore();
    }
  });

  it("invalidates a cookie when DASH_TOKEN rotates", () => {
    const secret = "test-only-session-secret";
    const now = Date.parse("2026-11-09T00:00:00.000Z");
    const cookie = signSession(secret, now, undefined, "old-token");
    expect(verifySession(secret, cookie, now, "old-token")).toBe(true);
    expect(verifySession(secret, cookie, now, "rotated-token")).toBe(false);
    expect(verifySession(secret, cookie, now)).toBe(true);
    // A cookie minted before tokens existed cannot pass once a token is set.
    const legacy = signSession(secret, now);
    expect(verifySession(secret, legacy, now, "old-token")).toBe(false);
  });
});

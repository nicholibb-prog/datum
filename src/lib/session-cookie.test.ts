import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadSessionSecret, signSession, verifySession } from "@/lib/session-cookie";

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

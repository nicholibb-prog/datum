import { describe, expect, it } from "vitest";

import { MASK, redactError, redactText, redactUrl } from "@/lib/redact";

describe("URL redaction (item 176)", () => {
  it("leaves an ordinary feed URL readable", () => {
    expect(redactUrl("https://feeds.example.org/world.xml")).toBe("https://feeds.example.org/world.xml");
  });

  it("masks userinfo", () => {
    expect(redactUrl("https://user:hunter2@feeds.example.org/rss")).toBe(`https://${MASK}@feeds.example.org/rss`);
    // A username with no password is still an identifier.
    expect(redactUrl("https://user@feeds.example.org/rss")).toBe(`https://${MASK}@feeds.example.org/rss`);
  });

  it("masks auth-shaped query values and keeps the rest", () => {
    const out = redactUrl("https://example.org/feed?api_key=abc123&token=xyz&lang=en");
    expect(out).toContain(`api_key=${MASK}`);
    expect(out).toContain(`token=${MASK}`);
    expect(out).toContain("lang=en");
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("xyz");
  });

  it("handles a malformed value without throwing", () => {
    expect(redactUrl("ht!tp://user:pw@host/?token=abc")).toBe(`ht!tp://${MASK}@host/?token=${MASK}`);
  });
});

describe("text redaction", () => {
  it("masks URLs inside an upstream error message", () => {
    const line = 'fetch failed for https://bob:secret@wires.example.org/rss?access_token=abc: ECONNRESET';
    const out = redactText(line);
    expect(out).toContain("wires.example.org");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("abc");
    expect(out).toContain("ECONNRESET");
  });

  it("masks bearer values and auth headers", () => {
    const out = redactText("Authorization: Bearer abcdef123456 sent X-Datum-Token: 987654321");
    expect(out).not.toContain("abcdef123456");
    expect(out).not.toContain("987654321");
  });

  it("reduces an unknown thrown value to one safe line", () => {
    expect(redactError(new Error("timeout at https://h.example/x?key=k"))).toBe(`Error: timeout at https://h.example/x?key=${MASK}`);
    expect(redactError("plain string")).toBe("plain string");
  });

  it("masks an Anthropic key in a header, in JSON and on its own", () => {
    // Put together here so no key-shaped text sits in the repository.
    const key = ["sk", "ant", "api03", "A1b2C3d4E5f6G7h8"].join("-");
    for (const text of [`x-api-key: ${key}`, `X-Api-Key=${key}`, `{"x-api-key":"${key}"}`, `authorization: Bearer ${key}`, `401 for ${key}.`]) {
      const safe = redactText(text);
      expect(safe, text).not.toContain("A1b2C3d4");
      expect(safe).toContain(MASK);
    }
    expect(redactText("x-api-key: plain-secret")).toBe(`x-api-key: ${MASK}`);
  });
});

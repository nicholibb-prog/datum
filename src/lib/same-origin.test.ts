import { describe, expect, it, vi } from "vitest";

import { sameOriginRequest } from "@/lib/same-origin";

const PORT = "43123";

function headers(init: Record<string, string>): Headers {
  return new Headers(init);
}

describe("summarize same-origin gate", () => {
  it("allows the desk page on loopback", () => {
    expect(sameOriginRequest(headers({ origin: `http://127.0.0.1:${PORT}` }), PORT)).toBe(true);
    expect(sameOriginRequest(headers({ origin: `http://localhost:${PORT}` }), PORT)).toBe(true);
    expect(sameOriginRequest(headers({ "sec-fetch-site": "same-origin" }), PORT)).toBe(true);
  });

  it("refuses foreign origins, other ports, and cross-site fetch metadata", () => {
    expect(sameOriginRequest(headers({ origin: "http://10.1.1.1:43123" }), PORT)).toBe(false);
    expect(sameOriginRequest(headers({ origin: "https://example.com" }), PORT)).toBe(false);
    expect(sameOriginRequest(headers({ origin: "http://127.0.0.1:8080" }), PORT)).toBe(false);
    expect(sameOriginRequest(headers({ origin: "not a url" }), PORT)).toBe(false);
    expect(sameOriginRequest(headers({ "sec-fetch-site": "cross-site" }), PORT)).toBe(false);
    expect(sameOriginRequest(headers({ "sec-fetch-site": "same-site" }), PORT)).toBe(false);
  });

  it("refuses a cross-site Origin even when Sec-Fetch-Site claims same-origin", () => {
    expect(
      sameOriginRequest(headers({ origin: "https://evil.example", "sec-fetch-site": "same-origin" }), PORT),
    ).toBe(false);
  });

  it("rejects a cross-site POST at the route before Ollama is touched", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { POST } = await import("@/app/api/summarize/route");
    const response = await POST(
      new Request(`http://127.0.0.1:${PORT}/api/summarize`, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
        body: JSON.stringify({ title: "A headline" }),
      }),
    );
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("lets a same-origin POST through to the local summarizer", async () => {
    vi.resetModules();
    const fetchSpy = vi.fn(async () => Response.json({ response: "Two factual sentences." }));
    vi.stubGlobal("fetch", fetchSpy);
    const { POST } = await import("@/app/api/summarize/route");
    const response = await POST(
      new Request(`http://127.0.0.1:${PORT}/api/summarize`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: `http://127.0.0.1:${PORT}` },
        body: JSON.stringify({ title: "A headline" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const calls = fetchSpy.mock.calls as unknown as [string][];
    const [target] = calls[0]!;
    expect(new URL(target).hostname).toBe("127.0.0.1");
    vi.unstubAllGlobals();
  });
});

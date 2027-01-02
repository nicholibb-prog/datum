// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SummaryButton } from "@/components/nest";

/**
 * W10-2..W10-5 were manual-repro only because round 1 had no jsdom/RTL. Both
 * are in the devDependencies now (round-2 allowlist), so the four claims are
 * component tests: the button's pending state, its result ownership, its
 * failure copy, and the double-click guard.
 *
 * Every test drives the real component. `fetch` is the only thing stubbed.
 */

const PENDING_LINE = /Asking Ollama at 127\.0\.0\.1:11434/;
// The label flips to "Summarizing on this machine…" while busy.
const BUTTON = /Summariz/;

/** A fetch that never answers until its AbortSignal fires, like a dead socket. */
function hangingFetch(): ReturnType<typeof vi.fn> {
  return vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  });
}

function button(): HTMLButtonElement {
  return screen.getByRole("button", { name: BUTTON });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SummaryButton (W10 triage claims)", () => {
  it("W10-2: a hung model ends at the 50 s client cap, re-enables the button and says so", async () => {
    vi.useFakeTimers();
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    render(<SummaryButton title="A headline" />);

    fireEvent.click(button());
    expect(button().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toMatch(PENDING_LINE);

    // The route answers 504 at 45 s; the client cap is 50 s. Advance past both.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50_000);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(button().disabled).toBe(false);
    // The same region now holds the answer, and only the answer.
    expect(screen.getByRole("status").textContent).toMatch(/^The local summarizer is taking too long\./);
    expect(screen.getByText(/taking too long\. Try again; the feed is unaffected\./)).toBeTruthy();
  });

  it("W10-3: a new record at the same stack position drops the previous result and aborts its call", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<SummaryButton title="Headline A" />);

    fireEvent.click(button());
    expect(button().disabled).toBe(true);
    const signal = (fetchMock.mock.calls[0]?.[1] as RequestInit).signal;
    expect(signal?.aborted).toBe(false);

    rerender(<SummaryButton title="Headline B" />);

    // A's call is cancelled and A's pending state is gone: B shows nothing.
    expect(signal?.aborted).toBe(true);
    expect(button().disabled).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByText(/Asking Ollama/)).toBeNull();
    expect(screen.queryByText(/taking too long/)).toBeNull();
  });

  it("W10-4: names the HTTP status instead of inventing an Ollama cause", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    render(<SummaryButton title="A headline" />);

    fireEvent.click(button());

    expect(await screen.findByText(/did not answer \(HTTP 500\)\. The feed is unaffected\./)).toBeTruthy();
    expect(screen.queryByText(/Ollama is not running/)).toBeNull();
  });

  it("W10-4: shows the server's named failure when the body carries one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "The summarizer is busy. Try again in a moment." }, { status: 429 })),
    );
    render(<SummaryButton title="A headline" />);

    fireEvent.click(button());

    expect(await screen.findByText("The summarizer is busy. Try again in a moment.")).toBeTruthy();
    expect(screen.queryByText(/did not answer/)).toBeNull();
  });

  it("W10-4: an ok answer with no text is 'returned nothing', not a success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: "   " })));
    render(<SummaryButton title="A headline" />);

    fireEvent.click(button());

    expect(await screen.findByText(/returned nothing\. Try again\./)).toBeTruthy();
  });

  it("W10-5: a double click sends one POST, not two", () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    render(<SummaryButton title="A headline" />);

    // Both clicks must land inside one act() so React has not re-rendered
    // `disabled` between them: that is the race the in-flight ref guards.
    act(() => {
      button().dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

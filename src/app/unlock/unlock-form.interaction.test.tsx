// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnlockForm } from "./unlock-form";

/**
 * G7: the unlock flow had no interaction test. It is the one screen a reader
 * meets before the desk, and its failure copy is the only thing between a wrong
 * token and a blank page, so every branch is clicked here.
 *
 * `next/navigation` is the only module replaced: the form's job is to decide
 * what to say and when to leave, and jsdom has no router to leave with.
 */
const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const respond = (status: number, body: unknown = {}) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

beforeEach(() => {
  push.mockReset();
  refresh.mockReset();
});

afterEach(() => {
  // No test globals in vitest.config.mts, so RTL cannot auto-register cleanup.
  cleanup();
  vi.unstubAllGlobals();
});

describe("unlock form (G7)", () => {
  it("unlock: asks for the token and submits it as JSON", async () => {
    const fetchMock = vi.fn(() => respond(200));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<UnlockForm />);

    expect(screen.getByText("Enter the desk token.")).toBeTruthy();
    await user.type(screen.getByLabelText("Desk token"), "  desk-token-9f2c  ");
    await user.click(screen.getByRole("button", { name: "Open the desk" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/"));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/session");
    expect(init.method).toBe("POST");
    // The token is sent as typed, whitespace included: trimming it here would
    // silently accept a different token than the operator pasted.
    expect(JSON.parse(String(init.body))).toEqual({ token: "  desk-token-9f2c  " });
    expect(refresh).toHaveBeenCalled();
  });

  it("says the token did not match and stays put on 401", async () => {
    vi.stubGlobal("fetch", vi.fn(() => respond(401)));
    const user = userEvent.setup();
    render(<UnlockForm />);

    await user.type(screen.getByLabelText("Desk token"), "wrong");
    await user.click(screen.getByRole("button", { name: "Open the desk" }));

    expect(await screen.findByText("The token did not match.")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("names the rate limit instead of pretending the token was wrong", async () => {
    vi.stubGlobal("fetch", vi.fn(() => respond(429)));
    const user = userEvent.setup();
    render(<UnlockForm />);

    await user.click(screen.getByRole("button", { name: "Open the desk" }));

    expect(await screen.findByText("Too many attempts. Wait a minute.")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("recovers from a dropped connection instead of sitting on 'Checking'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("network down"))),
    );
    const user = userEvent.setup();
    render(<UnlockForm />);

    await user.click(screen.getByRole("button", { name: "Open the desk" }));

    expect(await screen.findByText("Could not reach the desk. Check the connection and try again.")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("shows the checking state while the request is in flight", async () => {
    let settle: (value: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            settle = resolve;
          }),
      ),
    );
    const user = userEvent.setup();
    render(<UnlockForm />);

    await user.click(screen.getByRole("button", { name: "Open the desk" }));
    expect(screen.getByText("Checking the token.")).toBeTruthy();

    settle(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/"));
  });

  it("keeps the field labelled and the button reachable by keyboard", async () => {
    vi.stubGlobal("fetch", vi.fn(() => respond(401)));
    const user = userEvent.setup();
    render(<UnlockForm />);

    const field = screen.getByLabelText("Desk token");
    field.focus();
    await user.keyboard("abc{Enter}");

    expect(await screen.findByText("The token did not match.")).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });
});

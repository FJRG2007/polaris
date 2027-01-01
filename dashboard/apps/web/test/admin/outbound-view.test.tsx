// @vitest-environment jsdom

/** The outbound connections screen: what it lists, and cutting one off. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const setCutOffAction = vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({}));
vi.mock("@/app/(app)/admin/outbound/actions", () => ({ setCutOffAction }));

const { OutboundView } = await import("@/app/(app)/admin/outbound/outbound-view");

const row = (host: string, more: object = {}) => ({
    host,
    purpose: null,
    lastAt: "2026-12-30T10:00:00.000Z",
    blocked: false,
    ...more
});
const asked: URLSearchParams[] = [];
let ok = true;

beforeEach(() => {
    asked.length = 0;
    ok = true;
    vi.stubGlobal("fetch", async (url: string) => {
        const params = new URL(url, "http://polaris.test").searchParams;
        asked.push(params);
        return Response.json(
            params.get("cursor")
                ? { items: [row("c.example.test")], next: null }
                : {
                      items: [row("api.github.com", { purpose: "updates" }), row("b.example.test")],
                      next: "b.example.test"
                  },
            { status: ok ? 200 : 500 }
        );
    });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    setCutOffAction.mockClear();
});

it("says what each connection is for, and reads further", async () => {
    render(<OutboundView />, { wrapper: MessagesWrapper });
    expect(await screen.findByText(/Updates, the app store/)).toBeTruthy();
    expect(screen.getByText(/From something connected/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("c.example.test")).toBeTruthy();
    expect(screen.getByText("api.github.com")).toBeTruthy();
    expect(asked.at(-1)?.get("cursor")).toBe("b.example.test");
});

it("cuts one off, and puts it back when that fails", async () => {
    render(<OutboundView />, { wrapper: MessagesWrapper });
    const allowed = await screen.findByRole("switch", { name: "Allow b.example.test" });
    setCutOffAction.mockResolvedValueOnce({ error: "Could not change this connection" });
    fireEvent.click(allowed);
    expect(setCutOffAction).toHaveBeenCalledWith({ host: "b.example.test", blocked: true });
    expect(await screen.findByText("Could not change this connection")).toBeTruthy();
    expect(allowed.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(allowed);
    await waitFor(() => expect(allowed.getAttribute("aria-checked")).toBe("false"));
});

it("asks the server for what is typed, and offers another try when it fails", async () => {
    render(<OutboundView />, { wrapper: MessagesWrapper });
    await screen.findByText("b.example.test");
    ok = false;
    fireEvent.change(screen.getByLabelText("Search addresses"), { target: { value: "git" } });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(asked.at(-1)?.get("query")).toBe("git");
    ok = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

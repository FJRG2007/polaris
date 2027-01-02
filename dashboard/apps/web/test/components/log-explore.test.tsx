// @vitest-environment jsdom

/** Narrowing a log by moment and by field, the lines around a match, and kept searches. */

import { MessagesWrapper } from "../setup/i18n";
import { LogViewer } from "@/components/log-viewer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
    listLogSearchesAction: vi.fn(),
    saveLogSearchAction: vi.fn(),
    deleteLogSearchAction: vi.fn()
}));
vi.mock("@/app/(app)/log-search-actions", () => api);

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};
beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage?.clear?.();
    api.listLogSearchesAction.mockResolvedValue({ searches: [] });
});
afterEach(cleanup);

const LOG = Array.from({ length: 20 }, (_, n) => {
    const second = String(n * 2).padStart(2, "0");
    return `2026-12-30T10:00:${second}Z ${JSON.stringify({ msg: `step ${n}`, status: n === 10 ? 500 : 200, route: "/pay" })}`;
}).join("\n");
const rows = (container: HTMLElement) => [...container.querySelectorAll("[data-row]")].map((row) => row.textContent ?? "");
const show = () => render(<LogViewer log={LOG} name="shop" searchable />, { wrapper: MessagesWrapper }).container;

describe("a log's activity", () => {
    it("narrows to the moment chosen, and back", () => {
        const container = show();
        const bars = within(screen.getByRole("group", { name: "Lines over time" })).getAllByRole("button");
        fireEvent.click(bars[0]!);
        expect(rows(container)).toHaveLength(1);
        expect(rows(container)[0]).toContain("step 0");
        fireEvent.click(screen.getByRole("button", { name: /^Remove filter/ }));
        expect(rows(container)).toHaveLength(20);
    });

    it("is one stop for the keyboard, moved along with the arrows", () => {
        show();
        const bars = within(screen.getByRole("group", { name: "Lines over time" })).getAllByRole("button");
        bars[0]!.focus();
        fireEvent.keyDown(bars[0]!, { key: "ArrowRight" });
        expect(document.activeElement).toBe(bars[1]);
        expect(bars.filter((bar) => bar.tabIndex === 0)).toEqual([bars[1]]);
    });
});

describe("a log's fields", () => {
    it("narrows to a value, offering only fields that differ", () => {
        const container = show();
        fireEvent.click(screen.getByRole("button", { name: "Fields" }));
        expect(screen.queryByText("route")).toBeNull();
        fireEvent.click(screen.getByRole("checkbox", { name: /^500/ }));
        expect(rows(container)).toHaveLength(1);
        expect(rows(container)[0]).toContain("step 10");
    });

    it("is not offered for plain text", () => {
        render(<LogViewer log={"one\ntwo"} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("button", { name: "Fields" })).toBeNull();
        expect(screen.queryByRole("group", { name: "Lines over time" })).toBeNull();
    });
});

describe("a search", () => {
    it("shows the lines around each match on request", () => {
        const container = show();
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "step 10" } });
        expect(rows(container)).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: "Show the lines around each match" }));
        expect(rows(container)).toHaveLength(7);
        expect(screen.getByText("1 match")).toBeTruthy();
    });

    it("is kept under a name, and applied again", async () => {
        const search = { query: "step 1", levels: ["error", "warn", "info"], fields: { status: ["500"] } };
        api.listLogSearchesAction.mockResolvedValue({ searches: [{ id: "s1", name: "Failed steps", search }] });
        api.saveLogSearchAction.mockResolvedValue({ searches: [] });
        const container = show();
        fireEvent.click(screen.getByRole("button", { name: "Saved searches" }));
        fireEvent.click(await screen.findByRole("button", { name: "Failed steps" }));
        expect(rows(container)).toHaveLength(1);

        fireEvent.click(screen.getByRole("button", { name: "Saved searches" }));
        fireEvent.change(await screen.findByRole("textbox", { name: "Name for this search" }), { target: { value: "Mine" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(api.saveLogSearchAction).toHaveBeenCalledWith({ name: "Mine", search }));
    });

    it("cannot be kept while nothing is narrowed, and says when it was not", async () => {
        api.listLogSearchesAction.mockResolvedValue({ error: "Try again." });
        show();
        fireEvent.click(screen.getByRole("button", { name: "Saved searches" }));
        expect((await screen.findByRole("alert")).textContent).toBe("Try again.");
        expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    });
});

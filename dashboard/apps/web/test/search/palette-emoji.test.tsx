// @vitest-environment jsdom

/**
 * Comet's Emoji & Symbols command in the search panel, as Raycast's: found by
 * name from the root search, a grid of tiles eight to a row, the selected
 * tile's name in the footer, Enter copies, Ctrl+K for the rest, Escape backs
 * out one step at a time.
 */

import { MessagesWrapper } from "../setup/i18n";
import { CommandPalette } from "@/components/command-palette";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const show = vi.fn();
const writeText = vi.fn(async (_text: string) => undefined);

vi.mock("@/app/(app)/launcher-item-actions", () => ({
    listLauncherItemsAction: async () => ({ items: [] }),
    saveLauncherItemAction: async () => ({ items: [] }),
    orderLauncherFavoritesAction: async () => ({ items: [] }),
    resetLauncherRankingAction: async () => ({ ok: true })
}));
vi.mock("@/app/(app)/quicklink-actions", () => ({
    listQuicklinksAction: async () => ({ quicklinks: [], orgs: [] }),
    saveQuicklinkAction: async () => ({ quicklinks: [] }),
    deleteQuicklinkAction: async () => ({ quicklinks: [] }),
    importQuicklinksAction: async () => ({ quicklinks: [], added: 0, skipped: 0, rejected: 0 })
}));
vi.mock("@/app/(app)/snippet-actions", () => ({
    listSnippetsAction: async () => ({ snippets: [], orgs: [] }),
    saveSnippetAction: async () => ({ snippets: [] }),
    deleteSnippetAction: async () => ({ snippets: [] }),
    importSnippetsAction: async () => ({ snippets: [], added: 0, skipped: 0, rejected: 0 })
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn() }),
    usePathname: () => "/home"
}));

vi.mock("@polaris/ui", async (original) => ({
    ...(await original<typeof import("@polaris/ui")>()),
    useToast: () => ({ show, dismiss: vi.fn() })
}));

vi.mock("@/app/(app)/search-actions", () => ({
    clearSearchHistoryAction: vi.fn(async () => ({})),
    forgetSearchAction: vi.fn(async () => ({})),
    listRecentSearchesAction: vi.fn(async () => ({ recent: [] })),
    recordSearchAction: vi.fn(async () => ({}))
}));
vi.mock("@/app/(app)/chat/lock-actions", () => ({
    searchLockAction: async () => null,
    openLockedChatsAction: async () => ({ error: "wrong" })
}));
vi.mock("@/app/(app)/tour-actions", () => ({
    markOverviewAction: vi.fn(async () => undefined),
    shouldOfferOverviewAction: vi.fn(async () => false)
}));

Element.prototype.scrollIntoView = () => undefined;
// jsdom lays nothing out; the virtual grid draws the rows that fit the palette's list.
Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 416 });
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 560 });

beforeEach(() => {
    // This environment has no storage of its own; the command's memory needs one.
    const stored = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => void stored.set(key, value),
            removeItem: (key: string) => void stored.delete(key),
            clear: () => stored.clear()
        }
    });
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ hits: [], resources: [] }))
    );
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

async function openEmoji(): Promise<HTMLInputElement> {
    render(<CommandPalette appIds={["tasks"]} />, { wrapper: MessagesWrapper });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const field = (await screen.findByRole("combobox")) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "emoji" } });
    const row = await screen.findByRole("option", { name: "Search Emoji & Symbols" });
    expect(row.textContent).toContain("Command");
    fireEvent.click(row);
    await screen.findByRole("group", { name: "Emoji & Symbols" });
    return field;
}

const selected = () => document.getElementById(screen.getByRole("combobox").getAttribute("aria-activedescendant") ?? "");
const grid = () => screen.getByRole("group", { name: "Emoji & Symbols" });
const footer = () => screen.getByTestId("emoji-footer-name").textContent;

async function search(field: HTMLInputElement, text: string) {
    fireEvent.change(field, { target: { value: text } });
    await waitFor(() => expect(grid().textContent).toContain("Results"));
}

describe("Emoji & Symbols", () => {
    it("opens from the root search into an empty field with the grid and its categories", async () => {
        const field = await openEmoji();
        expect(field.value).toBe("");
        expect(field.placeholder).toBe("Search Emoji & Symbols...");
        expect(screen.getByRole("button", { name: "Category" }).textContent).toContain("All Categories");
        expect(grid().textContent).toContain("Smileys & Emotion");
        expect(grid().querySelectorAll("[role=option]").length).toBeGreaterThan(8);
        expect(selected()?.getAttribute("aria-label")).toBe("Grinning Face");
        expect(footer()).toBe("Search Emoji & Symbols - Grinning Face");
        // Quick AI is the root search's; it is not offered inside the command.
        fireEvent.change(field, { target: { value: "smile" } });
        expect(screen.queryByTestId("search-quick-ai-hint")).toBeNull();
    });

    it("finds by name, names the tile in the footer and copies it on Enter", async () => {
        const field = await openEmoji();
        await search(field, "thumbs up");
        expect(selected()?.getAttribute("aria-label")).toBe("Thumbs Up");
        expect(footer()).toBe("Search Emoji & Symbols - Thumbs Up");
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("\u{1F44D}"));
        await waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: "Copied to clipboard" })));
    });

    it("walks the grid with the arrows, eight tiles a row", async () => {
        const field = await openEmoji();
        const first = selected()!.id;
        fireEvent.keyDown(field, { key: "ArrowRight" });
        expect(selected()!.id).toBe("emoji-tile-1");
        fireEvent.keyDown(field, { key: "ArrowDown" });
        expect(selected()!.id).toBe("emoji-tile-9");
        fireEvent.keyDown(field, { key: "ArrowUp" });
        fireEvent.keyDown(field, { key: "ArrowLeft" });
        expect(selected()!.id).toBe(first);
    });

    it("offers copy, name, code point, favorites and skin tone on Ctrl+K", async () => {
        const field = await openEmoji();
        await search(field, "thumbs up");
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        const names = screen.getAllByRole("option").map((option) => option.getAttribute("aria-label"));
        expect(names.slice(0, 4)).toEqual(["Copy to Clipboard", "Copy Emoji Name", "Copy Code Point", "Add to Favorites"]);
        // No host to paste into here, so no paste is offered.
        expect(names).not.toContain("Paste to Active App");
        expect(names).toContain("Skin Tone: Medium");

        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("U+1F44D"));

        // The skin tone sticks, and the next copy wears it.
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.click(screen.getByRole("option", { name: "Skin Tone: Medium" }));
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("\u{1F44D}\u{1F3FD}"));
    });

    it("lists favorites and recently used first when nothing is typed", async () => {
        const field = await openEmoji();
        await search(field, "thumbs up");
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.click(screen.getByRole("option", { name: "Add to Favorites" }));
        fireEvent.keyDown(field, { key: "Enter" });
        fireEvent.change(field, { target: { value: "" } });
        await waitFor(() => expect(grid().textContent).toContain("Favorites"));
        expect(grid().textContent).toContain("Recently Used");
        expect(selected()?.getAttribute("aria-label")).toBe("Thumbs Up");
    });

    it("backs out one step per Escape: the actions, the text, then the command", async () => {
        const field = await openEmoji();
        await search(field, "heart");
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        expect(screen.getByRole("option", { name: "Copy Emoji Name" })).toBeTruthy();
        act(() => {
            fireEvent.keyDown(window, { key: "Escape" });
        });
        expect(screen.queryByRole("option", { name: "Copy Emoji Name" })).toBeNull();
        act(() => {
            fireEvent.keyDown(window, { key: "Escape" });
        });
        expect(field.value).toBe("");
        act(() => {
            fireEvent.keyDown(window, { key: "Escape" });
        });
        expect(screen.queryByRole("group", { name: "Emoji & Symbols" })).toBeNull();
        expect(screen.getByRole("combobox")).toBeTruthy();
    });
});

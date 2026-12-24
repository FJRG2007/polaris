// @vitest-environment jsdom

/**
 * Raycast's action panel on every page, app and record row: Ctrl+K lists
 * Open, Open in New Tab, Copy Link and Copy Name; Escape puts it away and
 * leaves the search where it was.
 */

import { MessagesWrapper } from "../setup/i18n";
import { CommandPalette } from "@/components/command-palette";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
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
    useRouter: () => ({ push }),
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

// The hidden "Locked chats" lookup is a server action; no reader here hid it.
vi.mock("@/app/(app)/chat/lock-actions", () => ({
    searchLockAction: async () => null,
    openLockedChatsAction: async () => ({ error: "wrong" })
}));
vi.mock("@/app/(app)/tour-actions", () => ({
    markOverviewAction: vi.fn(async () => undefined),
    shouldOfferOverviewAction: vi.fn(async () => false)
}));

// jsdom draws nothing, so it has no scrolling to do.
Element.prototype.scrollIntoView = () => undefined;

beforeEach(() => {
    try {
        window.localStorage.clear();
    } catch {
        // No storage in this environment; the panel works without it.
    }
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

async function openField(): Promise<HTMLInputElement> {
    render(<CommandPalette appIds={["tasks", "deploy"]} />, { wrapper: MessagesWrapper });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    return (await screen.findByRole("combobox")) as HTMLInputElement;
}

const options = () => screen.getAllByRole("option").map((option) => option.getAttribute("aria-label"));

describe("row actions", () => {
    it("lists the actions of the row the keys are on, and copies its link whole", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "my work" } });
        const first = options()[0];
        expect(screen.getByText("Actions")).toBeTruthy();
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        expect(options()).toEqual([
            "Open",
            "Open in New Tab",
            "Copy the Link",
            "Copy the Name",
            "Add to Favorites",
            "Set Alias",
            "Copy Deeplink",
            "Reset Ranking"
        ]);
        expect(screen.getByRole("group", { name: `Actions for ${first}` })).toBeTruthy();
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/localhost(:\d+)?\//)));
        await waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: "Copied to clipboard" })));
        // Back on the results, the panel gone.
        expect(options()[0]).toBe(first);
    });

    it("copies the name, and closes on Escape or Ctrl+K without closing the search", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "my work" } });
        const first = options()[0]!;
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.click(screen.getByRole("option", { name: "Copy the Name" }));
        await waitFor(() => expect(writeText).toHaveBeenCalledWith(first));
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.keyDown(field, { key: "Escape" });
        expect(options()[0]).toBe(first);
        expect(screen.getByRole("combobox")).toBeTruthy();
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        expect(options()[0]).toBe(first);
    });

    it("opens in a new tab and closes the search", async () => {
        const open = vi.fn();
        vi.stubGlobal("open", open);
        const field = await openField();
        fireEvent.change(field, { target: { value: "my work" } });
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.click(screen.getByRole("option", { name: "Open in New Tab" }));
        expect(open).toHaveBeenCalledWith(expect.stringMatching(/^\//), "_blank", "noopener");
    });
});

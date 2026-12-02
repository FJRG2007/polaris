// @vitest-environment jsdom

/**
 * Quicklinks in Comet: found by name or alias, the text after the alias filling
 * the first argument, missing arguments asked for in the field, and the link
 * opened with every value percent-encoded; a snippet found by its keyword,
 * filled in and copied.
 */

import { MessagesWrapper } from "../setup/i18n";
import { CommandPalette } from "@/components/command-palette";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
const show = vi.fn();
const writeText = vi.fn(async (_text: string) => undefined);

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

vi.mock("@/app/(app)/launcher-item-actions", () => ({
    listLauncherItemsAction: async () => ({ items: [] }),
    saveLauncherItemAction: async () => ({ items: [] }),
    orderLauncherFavoritesAction: async () => ({ items: [] }),
    resetLauncherRankingAction: async () => ({ ok: true })
}));

const base = { icon: "search", openWith: "default", orgId: null, orgName: null, editable: true } as const;
vi.mock("@/app/(app)/quicklink-actions", () => ({
    listQuicklinksAction: async () => ({
        quicklinks: [
            { ...base, id: "00000000-0000-4000-8000-000000000001", name: "GitHub Search", link: "https://github.com/search?q={argument name=\"term\"}", alias: "gh" },
            {
                ...base,
                id: "00000000-0000-4000-8000-000000000002",
                name: "Ticket",
                link: "https://tracker.test/{argument name=\"project\"}/{argument name=\"number\"}",
                alias: null
            }
        ],
        orgs: []
    }),
    saveQuicklinkAction: async () => ({ quicklinks: [] }),
    deleteQuicklinkAction: async () => ({ quicklinks: [] }),
    importQuicklinksAction: async () => ({ quicklinks: [], added: 0, skipped: 0, rejected: 0 })
}));
vi.mock("@/app/(app)/snippet-actions", () => ({
    listSnippetsAction: async () => ({
        snippets: [
            {
                id: "00000000-0000-4000-8000-000000000003",
                name: "Signature",
                text: "Best, {argument name=\"who\"}",
                keyword: ";sig",
                orgId: null,
                orgName: null,
                editable: true
            }
        ],
        orgs: []
    }),
    saveSnippetAction: async () => ({ snippets: [] }),
    deleteSnippetAction: async () => ({ snippets: [] }),
    importSnippetsAction: async () => ({ snippets: [], added: 0, skipped: 0, rejected: 0 })
}));

// jsdom draws nothing, so it has no scrolling to do.
Element.prototype.scrollIntoView = () => undefined;

const open = vi.fn();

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
    vi.stubGlobal("open", open);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

async function openField(): Promise<HTMLInputElement> {
    render(<CommandPalette appIds={["tasks"]} />, { wrapper: MessagesWrapper });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    return (await screen.findByRole("combobox")) as HTMLInputElement;
}

async function typed(field: HTMLInputElement, value: string, first: string): Promise<void> {
    fireEvent.change(field, { target: { value } });
    await waitFor(() => expect(screen.getAllByRole("option")[0]?.getAttribute("aria-label")).toBe(first));
}

describe("quicklinks", () => {
    it("opens an alias with the rest as its argument, encoded", async () => {
        const field = await openField();
        await typed(field, "gh a&b c", "GitHub Search");
        expect(screen.getByRole("group", { name: "Quicklinks" })).toBeTruthy();
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(open).toHaveBeenCalledWith("https://github.com/search?q=a%26b%20c", "_blank", "noopener"));
    });

    it("asks for each missing argument in the field, and Escape gives the search back", async () => {
        const field = await openField();
        await typed(field, "tick", "Ticket");
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(field.placeholder).toBe("project for Ticket"));
        fireEvent.keyDown(field, { key: "Enter" });
        expect(field.placeholder).toBe("project for Ticket");
        fireEvent.change(field, { target: { value: "POL" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(field.placeholder).toBe("number for Ticket"));
        fireEvent.keyDown(field, { key: "Escape" });
        await waitFor(() => expect(field.value).toBe("tick"));
        expect(open).not.toHaveBeenCalled();
    });

    it("opens once the last argument is given", async () => {
        const field = await openField();
        await typed(field, "Ticket POL", "Ticket");
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(field.placeholder).toBe("number for Ticket"));
        fireEvent.change(field, { target: { value: "42" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(open).toHaveBeenCalledWith("https://tracker.test/POL/42", "_blank", "noopener"));
    });

    it("fills a snippet's argument and copies it where there is no desktop", async () => {
        const field = await openField();
        await typed(field, ";sig", "Signature");
        expect(screen.getByRole("group", { name: "Snippets" })).toBeTruthy();
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(field.placeholder).toBe("who for Signature"));
        fireEvent.change(field, { target: { value: "Ana" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("Best, Ana"));
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: "Copied, ready to paste" }));
    });
});

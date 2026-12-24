// @vitest-environment jsdom

/**
 * Comet's favorites and aliases: favorites lead an empty search, an alias typed
 * whole leads any ranking, and Ctrl+K adds a favorite, sets an alias in the
 * field and copies a polaris:// deeplink.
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

const saved: unknown[] = [];
let stored = [
    { href: "/drive", label: "Drive", favorite: true, position: 0, alias: "dr", hotkey: null },
    { href: "/tasks", label: "Tasks", favorite: true, position: 1, alias: null, hotkey: null }
];
vi.mock("@/app/(app)/launcher-item-actions", () => ({
    listLauncherItemsAction: vi.fn(async () => ({ items: stored })),
    saveLauncherItemAction: vi.fn(async (patch: { href: string; label: string; alias?: string | null; favorite?: boolean }) => {
        saved.push(patch);
        stored = [
            ...stored.filter((item) => item.href !== patch.href),
            { href: patch.href, label: patch.label, favorite: patch.favorite ?? false, position: 2, alias: patch.alias ?? null, hotkey: null }
        ];
        return { items: stored };
    }),
    orderLauncherFavoritesAction: vi.fn(async () => ({ items: stored })),
    resetLauncherRankingAction: vi.fn(async () => ({ ok: true }))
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

describe("favorites and aliases", () => {
    it("lists the favorites first on an empty search, in their order", async () => {
        await openField();
        await waitFor(() => expect(screen.getByRole("group", { name: "Favorites" })).toBeTruthy());
        expect(options().slice(0, 2)).toEqual(["Drive", "Tasks"]);
    });

    it("puts an alias match above everything else", async () => {
        const field = await openField();
        await waitFor(() => expect(screen.getByRole("group", { name: "Favorites" })).toBeTruthy());
        fireEvent.change(field, { target: { value: "dr" } });
        expect(options()[0]).toBe("Drive");
        expect(screen.getByRole("group", { name: "Alias" })).toBeTruthy();
    });

    it("sets an alias from Ctrl+K in the field and copies a deeplink", async () => {
        const field = await openField();
        await waitFor(() => expect(screen.getByRole("group", { name: "Favorites" })).toBeTruthy());
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        expect(options()).toContain("Set Alias");
        expect(options()).toContain("Move Up");
        expect(options()).not.toContain("Set Hotkey");
        fireEvent.click(screen.getByRole("option", { name: "Copy Deeplink" }));
        await waitFor(() =>
            expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^polaris:\/\/open\?server=.+&path=%2Ftasks$/))
        );
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        fireEvent.click(screen.getByRole("option", { name: "Set Alias" }));
        expect(field.placeholder).toBe("Alias for Tasks");
        fireEvent.change(field, { target: { value: "Work Items" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(saved).toContainEqual({ href: "/tasks", label: "Tasks", alias: "Work Items" }));
    });
});

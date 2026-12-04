// @vitest-environment jsdom

/**
 * The palette in Polaris Desktop's Alt+Space window ranks its own results and
 * the computer's programs as one list, by how their names answer the text
 * (Raycast's root search): a program named "Discord" leads a page that only
 * mentions Discord in its description (BUG-0288).
 */

import { MessagesWrapper } from "../setup/i18n";
import type { SearchHost } from "@/lib/search/search-host";
import { CommandPalette } from "@/components/command-palette";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
    usePathname: () => "/launcher"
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

const RESOURCES = [
    { id: "w1", kind: "service", label: "Webhooks", context: "Discord and Slack notifications", href: "/apps/deploy/w1" },
    { id: "b1", kind: "service", label: "Discord bot", context: "Prod", href: "/apps/deploy/b1" },
    { id: "c1", kind: "service", label: "Chat relay", context: "Vesktop bridge", href: "/apps/deploy/c1" }
];

/** A host that answers every text with these programs, in the order the desktop ranked them. */
function hostWith(rows: { title: string; }[]): SearchHost {
    return {
        query: vi.fn(async () => ({ rows: rows.map((row, at) => ({ id: String(at), kind: "app", subtitle: "Application", ...row })) })),
        run: vi.fn(),
        navigate: vi.fn(),
        close: vi.fn(),
        onOpened: () => undefined
    };
}

beforeEach(() => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) => (input === "/api/search" ? Response.json({ resources: RESOURCES }) : Response.json({ recent: [] })))
    );
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** The titles of the options once `wanted` are all drawn, top to bottom. */
async function optionsFor(host: SearchHost, text: string, wanted: string[]): Promise<string[]> {
    render(<CommandPalette appIds={[]} host={host} />, { wrapper: MessagesWrapper });
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: text } });
    await waitFor(() => {
        const names = screen.getAllByRole("option").map((option) => option.textContent ?? "");
        for (const title of wanted) expect(names.some((name) => name.includes(title))).toBe(true);
    });
    return screen.getAllByRole("option").map((option) => option.textContent ?? "");
}

function at(names: string[], title: string): number {
    return names.findIndex((name) => name.includes(title));
}

describe("the launcher window's ranking", () => {
    it("lists the installed program named what was typed before a page that only mentions it", async () => {
        const names = await optionsFor(hostWith([{ title: "Discord" }]), "discord", ["Discord", "Webhooks", "Discord bot"]);
        const app = names.findIndex((name) => name.startsWith("Discord") && !name.includes("Discord bot"));
        expect(app).toBeGreaterThanOrEqual(0);
        expect(app).toBeLessThan(at(names, "Webhooks"));
        // A name that is the text leads one that only starts with it.
        expect(app).toBeLessThan(at(names, "Discord bot"));
        // A name that starts with it leads a match in the description.
        expect(at(names, "Discord bot")).toBeLessThan(at(names, "Webhooks"));
    });

    it("keeps each search's own order among matches of the same kind", async () => {
        // Both start with the text: the desktop's order (what was used more) stands.
        const used = await optionsFor(hostWith([{ title: "Discord PTB" }, { title: "Discord Canary" }]), "discord", ["Discord PTB", "Discord Canary"]);
        expect(at(used, "Discord PTB")).toBeLessThan(at(used, "Discord Canary"));
        cleanup();

        // Neither name carries the text (one found by its description, one by its
        // file name): Polaris's result first, as before.
        const unnamed = await optionsFor(hostWith([{ title: "Chat client" }]), "vesktop", ["Chat relay", "Chat client"]);
        expect(at(unnamed, "Chat relay")).toBeLessThan(at(unnamed, "Chat client"));
    });
});

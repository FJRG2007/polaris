// @vitest-environment jsdom

/**
 * The launcher's clock commands ("timer 10m") are answered by whichever
 * installed app declares the clock parser in its manifest
 * (`polaris.integrations.launcherParsers`), for whoever can open that app -
 * never by an app named in the palette (BUG-0229).
 */

import { MessagesWrapper } from "../setup/i18n";
import { CommandPalette } from "@/components/command-palette";
import { registerAppIntegrations } from "@/lib/apps/app-integrations";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
const show = vi.fn();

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
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const BAKERY = {
    app: "bakery",
    opens: [],
    screenKinds: [],
    references: [],
    searchesRecords: false,
    recordWords: [],
    launcherParsers: [
        {
            parser: "clock" as const,
            post: "/api/bakery/clock",
            opens: { alarm: "/bakery/time?tab=alarms", timer: "/bakery/time?tab=timers", stopwatch: "/bakery/time?tab=watch" }
        }
    ]
};

afterEach(() => registerAppIntegrations([]));

async function typeIn(appIds: string[], text: string): Promise<void> {
    render(<CommandPalette appIds={appIds} />, { wrapper: MessagesWrapper });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const field = (await screen.findByRole("combobox")) as HTMLInputElement;
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: "Enter" });
}

function posted(): string[] {
    return vi.mocked(fetch).mock.calls.map(([url]) => String(url));
}

describe("clock commands in the launcher", () => {
    it("are posted to the app that declares the clock parser", async () => {
        registerAppIntegrations([BAKERY]);
        await typeIn(["bakery"], "timer 10m");
        await waitFor(() => expect(posted()).toContain("/api/bakery/clock"));
        await waitFor(() => expect(show).toHaveBeenCalled());
    });

    it("are not offered to somebody who cannot open that app, nor with no app declaring one", async () => {
        registerAppIntegrations([BAKERY]);
        await typeIn(["tasks"], "timer 10m");
        cleanup();
        registerAppIntegrations([]);
        await typeIn(["calendar"], "timer 10m");
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(posted().filter((url) => url.includes("clock"))).toEqual([]);
    });
});

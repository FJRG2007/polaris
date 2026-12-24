// @vitest-environment jsdom

/**
 * Drive files in the palette: "/files" walks the drives server-side, lists
 * the matches with the selected one's details beside them (Raycast's list with
 * detail), pages in more near the end, and Ctrl+K offers the file actions.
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

const file = (index: number) => ({
    connectionId: "drive-1",
    connectionName: "Team drive",
    path: `Photos/2026/beach-${index}.jpg`,
    name: `beach-${index}.jpg`,
    kind: "file" as const,
    size: "2048",
    modifiedAt: "2026-11-30T10:00:00.000Z",
    createdAt: "2026-11-29T10:00:00.000Z"
});

const requests: string[] = [];

async function answer(input: RequestInfo | URL): Promise<Response> {
    const url = String(input);
    requests.push(url);
    if (url.startsWith("/api/search/files/details")) {
        return Response.json({
            ...file(0),
            image: { width: 4032, height: 3024, format: "jpeg" },
            exif: { make: "Canon", model: "EOS R6", taken: "2026-07-01 12:30:00" },
            gpsHidden: true
        });
    }
    if (url.startsWith("/api/search/files")) {
        const cursor = Number(new URL(url, "http://x").searchParams.get("cursor") ?? 0);
        const page = Array.from({ length: cursor === 0 ? 20 : 5 }, (_, index) => file(cursor + index));
        return Response.json({ hits: page, next: cursor === 0 ? 20 : null, truncated: false });
    }
    return Response.json({ hits: [], resources: [] });
}

// jsdom draws nothing, so it has no scrolling to do.
Element.prototype.scrollIntoView = () => undefined;

beforeEach(() => {
    try {
        window.localStorage.clear();
    } catch {
        // No storage in this environment; the panel works without it.
    }
    vi.stubGlobal("fetch", vi.fn(answer));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

async function openField(): Promise<HTMLInputElement> {
    render(<CommandPalette appIds={["tasks", "drive"]} />, { wrapper: MessagesWrapper });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    return (await screen.findByRole("combobox")) as HTMLInputElement;
}

const options = () => screen.getAllByRole("option").map((option) => option.getAttribute("aria-label"));

async function filesFor(term: string): Promise<HTMLInputElement> {
    const field = await openField();
    fireEvent.change(field, { target: { value: "/files " } });
    fireEvent.change(field, { target: { value: term } });
    await waitFor(() => expect(options()[0]).toBe("beach-0.jpg"), { timeout: 3000 });
    return field;
}

describe("file search", () => {
    beforeEach(() => {
        requests.length = 0;
    });

    it("asks for a name before walking any drive", async () => {
        const field = await openField();
        fireEvent.change(field, { target: { value: "/files " } });
        expect(await screen.findByText("Type a file name, *.pdf or a path")).toBeTruthy();
        expect(requests.some((url) => url.startsWith("/api/search/files"))).toBe(false);
    });

    it("lists the matches with the selected file's details beside them", async () => {
        await filesFor("beach");
        const panel = screen.getByTestId("search-file-details");
        expect(panel.textContent).toContain("Team drive / Photos/2026");
        expect(panel.textContent).toContain("Image (JPG)");
        await waitFor(() => expect(panel.textContent).toContain("4032 x 3024 px"), { timeout: 3000 });
        expect(panel.textContent).toContain("Canon EOS R6");
        // The position is not this reader's to see.
        expect(panel.textContent).toContain("Hidden");
    });

    it("pages in the rest once the keys reach the end of the list", async () => {
        const field = await filesFor("beach");
        for (let step = 0; step < 17; step++) fireEvent.keyDown(field, { key: "ArrowDown" });
        await waitFor(() => expect(options()).toHaveLength(25), { timeout: 3000 });
        expect(requests).toContain("/api/search/files?q=beach&cursor=20");
    });

    it("offers the file actions on Ctrl+K and opens Drive's Share on the file", async () => {
        const field = await filesFor("beach");
        fireEvent.keyDown(field, { key: "k", ctrlKey: true });
        expect(options()).toEqual(["Open", "Open in Drive", "Copy the Link", "Download", "Share the File", "Add to Favorites", "Set Alias", "Copy Deeplink", "Reset Ranking"]);
        fireEvent.click(screen.getByRole("option", { name: "Share the File" }));
        await waitFor(() =>
            expect(push).toHaveBeenCalledWith("/drive?c=drive-1&p=Photos%2F2026&share=beach-0.jpg")
        );
    });

    it("opens the file itself on Enter", async () => {
        const open = vi.fn();
        vi.stubGlobal("open", open);
        const field = await filesFor("beach");
        fireEvent.keyDown(field, { key: "Enter" });
        expect(open).toHaveBeenCalledWith(
            "/api/drive/download?c=drive-1&p=Photos%2F2026%2Fbeach-0.jpg&disposition=inline",
            "_blank",
            "noopener"
        );
    });
});

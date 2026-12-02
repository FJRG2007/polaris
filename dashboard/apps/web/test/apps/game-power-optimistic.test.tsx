// @vitest-environment jsdom

/**
 * Start and Stop on the server list land at once and never hold the page.
 *
 * BUG-0243: choosing Stop from a server's menu left the whole table unresponsive
 * for seconds. Every row's buttons hung off one page-wide transition that waited
 * for the world to be written out, the container to go down, a full re-render of
 * the page and a fresh round trip into every container - and the action itself
 * was a server action, which Next runs one at a time, so anything else pressed
 * meanwhile queued behind it. Now the row says Stopping the moment it is pressed,
 * the other rows stay usable, and a refusal puts the row back and says why.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameServerFacts } from "@polaris-app/game-servers/src/lib/games-service";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@polaris/app-host/client", async () => {
    const { useLayoutEffect } = await import("react");
    return {
        hostUi: {
            relativeTime: { relativeTime: () => "now" },
            copyButton: { CopyButton: () => null },
            gameLogo: { GameLogo: () => null },
            displayFormat: { useDisplayFormat: () => ({ dateTime: (at: number) => String(at) }) },
            snapshotCache: {
                readSnapshot: () => null,
                writeSnapshot: () => undefined,
                dropSnapshots: () => undefined
            },
            liveRead: {
                useKeptSnapshot: () => useLayoutEffect(() => undefined, [])
            },
            structuralMerge: { mergeUnchanged: <T,>(_previous: T, next: T) => next },
            confirmDialog: { useConfirm: () => [async () => true, null] },
            i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" }
        }
    };
});
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));
// Dialogs the list opens on demand; none is open in these tests.
vi.mock("@polaris-app/game-servers/src/screens/new-server-dialog", () => ({ NewServerDialog: () => null }));
vi.mock("@polaris-app/game-servers/src/screens/dns-leftovers-notice", () => ({
    DnsLeftoversNotice: () => null
}));
vi.mock("@polaris-app/game-servers/src/screens/duplicate-parts", () => ({
    CopyStatus: () => null,
    DuplicateServerDialog: () => null
}));
vi.mock("@polaris-app/game-servers/src/components/use-game-presence", () => ({
    useGamePresence: () => ({ at: 0, servers: new Map() })
}));
vi.mock("@polaris-app/game-servers/src/screens/actions", () => ({
    deleteGameServerAction: async () => ({}),
    installGameServersAction: async () => ({}),
    retryDuplicateAction: async () => ({}),
    setGameServerPrefAction: async () => ({})
}));

const { GamesView } = await import("@polaris-app/game-servers/src/screens/games-view");
const { ToastProvider } = await import("@polaris/ui");

function facts(id: string, name: string): GameServerFacts {
    return {
        id,
        name,
        catalogId: "minecraft",
        catalogName: "Minecraft",
        game: "minecraft",
        applicationId: `app-${id}`,
        serverName: "node-0",
        running: true,
        address: `${id}.mc.example.com`,
        slots: 20,
        release: "1.21.4",
        software: "Paper",
        edition: "java",
        crossplay: false,
        lastOnlineAt: null,
        onlineSince: null,
        message: null
    };
}

function seed(id: string, name: string) {
    return {
        id,
        name,
        catalogId: "minecraft",
        catalogName: "Minecraft",
        game: "minecraft" as const,
        applicationId: `app-${id}`,
        status: "running",
        canManage: true,
        canRemove: false,
        favorite: false,
        archived: false,
        duplicate: { allowed: false as const, reason: "cannot-create" as const },
        copy: null
    };
}

const ROWS = [facts("alpha", "Alpha"), facts("beta", "Beta")];
let answerPower: (response: Response) => void = () => undefined;
const powerAsked = vi.fn();

beforeEach(() => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url === "/api/apps/games") return Response.json({ servers: ROWS });
            if (url === "/api/apps/games/live") return Response.json({ servers: [] });
            if (url === "/api/apps/games/power") {
                powerAsked(JSON.parse(String(init?.body)));
                return new Promise<Response>((resolve) => {
                    answerPower = resolve;
                });
            }
            throw new Error(`unexpected fetch ${url}`);
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    powerAsked.mockClear();
});

function isDisabled(element: HTMLElement): boolean {
    return (element as HTMLButtonElement).disabled;
}

function rowOf(name: string): HTMLElement {
    const row = screen.getByRole("link", { name }).closest("tr");
    if (!row) throw new Error(`no row for ${name}`);
    return row;
}

async function renderList() {
    render(
        <ToastProvider>
            <GamesView servers={[seed("alpha", "Alpha"), seed("beta", "Beta")]} installed canCreate={false} />
        </ToastProvider>
    );
    // Start and Stop are offered once this visit's own read of the facts is in.
    await waitFor(() =>
        expect(isDisabled(within(rowOf("Alpha")).getByRole("button", { name: "Stop Alpha" }))).toBe(false)
    );
}

describe("power actions on the server list", () => {
    it("shows Stopping at once and leaves every other row usable", async () => {
        await renderList();
        fireEvent.click(within(rowOf("Alpha")).getByRole("button", { name: "Stop Alpha" }));

        // The row changes before anything has answered.
        expect(await within(rowOf("Alpha")).findByText("Stopping")).toBeTruthy();
        expect(powerAsked).toHaveBeenCalledWith({ server: "alpha", action: "stop" });
        // Only this row's power control waits; the next server is still a click away.
        expect(isDisabled(within(rowOf("Alpha")).getByRole("button", { name: "Start Alpha" }))).toBe(true);
        expect(isDisabled(within(rowOf("Beta")).getByRole("button", { name: "Stop Beta" }))).toBe(false);
        expect(isDisabled(within(rowOf("Beta")).getByRole("button", { name: "Keep Beta at the top" }))).toBe(false);

        await act(async () => answerPower(Response.json({ ok: true })));
        await waitFor(() => expect(within(rowOf("Alpha")).getByText("Stopped")).toBeTruthy());
        expect(isDisabled(within(rowOf("Alpha")).getByRole("button", { name: "Start Alpha" }))).toBe(false);
    });

    it("puts the row back and says why when the stop is refused", async () => {
        await renderList();
        fireEvent.click(within(rowOf("Alpha")).getByRole("button", { name: "Stop Alpha" }));
        expect(await within(rowOf("Alpha")).findByText("Stopping")).toBeTruthy();

        await act(async () =>
            answerPower(Response.json({ error: "The machine is offline" }, { status: 400 }))
        );

        expect(await screen.findByText("The machine is offline")).toBeTruthy();
        await waitFor(() =>
            expect(isDisabled(within(rowOf("Alpha")).getByRole("button", { name: "Stop Alpha" }))).toBe(false)
        );
        expect(within(rowOf("Alpha")).queryByText("Stopping")).toBeNull();
    });
});

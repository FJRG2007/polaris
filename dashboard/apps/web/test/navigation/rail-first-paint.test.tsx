// @vitest-environment jsdom

/**
 * The rail inside a game server or an organization is in the same paint as the
 * screen, never after it.
 *
 * The screens a reader may open there depend on their grants, which only the
 * server knows. The rail used to ask a route for them once the page was up, so a
 * game server's Console, Players and the rest appeared a moment after the page
 * they belong to. Now the server render that draws the screen hands them over:
 * the shell's on a full load (so they are in the HTML), the page's own on every
 * navigation after it (recorded before the browser paints), and the tab's
 * session for a screen visited before. None of these waits on the network, and
 * the network is never asked - every fetch here would hang forever.
 */

import { withMessages } from "../setup/i18n";
import type { InstalledAppNav } from "@/lib/apps";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const ID = "6f2d1c34-2b6b-4a4b-9f0e-1c2d3e4f5a6b";
let pathname = `/game-servers/${ID}/console`;

vi.mock("next/navigation", () => ({
    useRouter: () => ({ prefetch: () => {}, push: () => {} }),
    usePathname: () => pathname
}));
vi.mock("@/app/(app)/app-launcher-actions", () => ({ saveFavoriteAppsAction: async () => ({}) }));
vi.mock("@/app/(app)/launcher-waiting-actions", () => ({ markLauncherReadAction: async () => ({}) }));
vi.mock("@/components/notifications/notifications-provider", () => ({
    useHoldConversationNotices: () => () => ({ settle: () => undefined, abandon: () => undefined })
}));
vi.mock("@/components/app-unread", () => ({
    useAppUnread: () => ({}),
    useServerUnread: () => ({}),
    anythingWaiting: () => false,
    useNudgeAppUnread: () => () => () => undefined
}));

const { FavoriteAppsProvider } = await import("@/components/favorite-apps");
const { AppSidebar } = await import("@/components/app-sidebar");
const { RailNavProvider, SeedRailNav, resetRailNav } = await import("@/components/rail-nav-seed");

const SERVER: InstalledAppNav = {
    name: "cursed",
    tabs: ["", "console", "players", "panel", "anticheat", "settings"],
    labels: {}
};

const asked: string[] = [];

beforeEach(() => {
    pathname = `/game-servers/${ID}/console`;
    asked.length = 0;
    window.sessionStorage.clear();
    resetRailNav();
    vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
            asked.push(String(url));
            return new Promise<Response>(() => undefined);
        })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function rail(children?: React.ReactNode, seed = {}) {
    return withMessages(
        <RailNavProvider seed={seed}>
            <FavoriteAppsProvider initial={[]} initialHome={null}>
                {children}
                <AppSidebar appIds={["overview", "games", "apps"]} />
            </FavoriteAppsProvider>
        </RailNavProvider>
    );
}

describe("a game server's rail", () => {
    it("is in the server's HTML on a full load", () => {
        const html = renderToString(rail(null, { installed: { id: ID, nav: SERVER } }));
        for (const label of ["Overview", "Console", "Players", "Side panel", "Anti-cheat", "Settings"])
            expect(html).toContain(`>${label}<`);
        // Only what this reader holds: Ranks was not handed over.
        expect(html).not.toContain(">Ranks<");
        expect(asked.filter((url) => url.includes("/nav"))).toEqual([]);
    });

    it("arrives with the page it was navigated to, before anything is fetched", () => {
        render(rail(<SeedRailNav installed={{ id: ID, nav: SERVER }} />));
        // Read at once, not waited for: the page's answer lands before paint.
        expect(screen.getByRole("link", { name: "Console" })).toBeTruthy();
        expect(screen.getByRole("link", { name: "Side panel" })).toBeTruthy();
        expect(asked.filter((url) => url.includes("/nav"))).toEqual([]);
    });

    it("is drawn from the session on a revisit, while the page is still on its way", () => {
        const first = render(rail(<SeedRailNav installed={{ id: ID, nav: SERVER }} />));
        first.unmount();
        resetRailNav();
        render(rail());
        expect(screen.getByRole("link", { name: "Players" })).toBeTruthy();
        expect(asked.filter((url) => url.includes("/nav"))).toEqual([]);
    });

    it("switches between the server's screens in place", () => {
        const push = vi.spyOn(window.history, "pushState");
        render(rail(null, { installed: { id: ID, nav: SERVER } }));
        fireEvent.click(screen.getByRole("link", { name: "Players" }));
        expect(push).toHaveBeenCalledWith(null, "", `/game-servers/${ID}/players`);
        push.mockRestore();
    });

    it("keeps the Apps rail for another server it knows nothing about", () => {
        const html = renderToString(rail(null, { installed: { id: "another", nav: SERVER } }));
        expect(html).not.toContain(">Side panel<");
    });
});

describe("an organization's rail", () => {
    it("offers the screens the reader's role holds on the first paint", () => {
        pathname = "/account/organizations/acme";
        const html = renderToString(
            rail(null, { org: { slug: "acme", nav: { name: "Acme", permissions: ["org.read", "roles.manage"], canDelete: false } } })
        );
        expect(html).toContain(">Roles<");
        expect(html).not.toContain(">Domains<");
        expect(asked.filter((url) => url.includes("/nav"))).toEqual([]);
    });
});

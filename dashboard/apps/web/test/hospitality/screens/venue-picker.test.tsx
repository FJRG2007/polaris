// @vitest-environment jsdom

/**
 * Venues are picked in the app bar like every other project (owner,
 * 2026-12-01): beside the app switcher, through the same paged picker as the
 * firewall scope and Deploy's project, with the choice in the address. What the
 * bar names is what the server says the screen is on. A linked device is shown
 * its venue's name and nothing to open, "New venue" is a manager's, and a pick
 * is kept for the tab and the browser so a screen opened from the rail keeps it.
 */

import { freshWebStorage } from "../../helpers/memory-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const A = "0190f0a0-0000-7000-8000-00000000000a";
const B = "0190f0a0-0000-7000-8000-00000000000b";
const KEY = "hospitality:venue:user-1";

const nav = vi.hoisted(() => ({
    search: "",
    pathname: "/hospitality/kitchen",
    pushed: [] as string[]
}));
const server = vi.hoisted(() => ({
    venues: [] as { id: string; name: string }[],
    locked: null as { id: string; name: string } | null,
    asked: [] as (string | null)[],
    pages: [] as Record<string, unknown>[]
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        prefetch: () => {},
        push: (href: string) => nav.pushed.push(href),
        replace: () => {}
    }),
    usePathname: () => nav.pathname,
    useSearchParams: () => new URLSearchParams(nav.search)
}));
vi.mock("@polaris/app-host/client", async () => {
    const { PagedPicker } = await import("@/components/paged-picker");
    const { HeaderPortal } = await import("@/components/header-portal");
    return {
        hostUi: {
            i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" },
            pagedPicker: { PagedPicker },
            headerPortal: { HeaderPortal }
        }
    };
});
// The server, as the picker's two actions answer it (their own rules are venue-picker-actions.test.ts).
vi.mock("@polaris-app/hospitality/src/actions/venues", () => ({
    venuePickAction: async ({ venueId }: { venueId: string | null }) => {
        server.asked.push(venueId);
        if (server.locked) return { ok: true, venue: server.locked, locked: true };
        return {
            ok: true,
            venue: server.venues.find((venue) => venue.id === venueId) ?? server.venues[0] ?? null,
            locked: false
        };
    },
    venueOptionsAction: async (input: { query?: string; ids?: string[] }) => {
        server.pages.push(input);
        const query = (input.query ?? "").toLowerCase();
        const items = server.venues.filter(
            (venue) =>
                (!input.ids || input.ids.includes(venue.id)) &&
                venue.name.toLowerCase().includes(query)
        );
        return { items, next: null };
    }
}));

const { VenuePicker, NEW_VENUE_OPTION } =
    await import("@polaris-app/hospitality/src/screens/venue-picker");
const { announceVenueSaved } = await import("@polaris-app/hospitality/src/screens/venue-events");
const { NewOptionIcon } = await import("@polaris/ui");

/** The + every picker's "New ..." entry carries (Deploy's project and environment, Places'). */
function sharedPlus(): string {
    const { container, unmount } = render(<NewOptionIcon />);
    const svg = container.innerHTML;
    unmount();
    return svg;
}

/** The page as the shell and the hospitality frame draw it: the bar's slot, and the frame's memory key. */
function page(manager = true) {
    document.body.innerHTML = `<header><div id="polaris-header-slot"></div></header>`;
    const frame = document.createElement("div");
    frame.setAttribute("data-hospitality-venue-key", KEY);
    document.body.appendChild(frame);
    return render(<VenuePicker manager={manager} />, { container: frame });
}

const bar = () => document.getElementById("polaris-header-slot")!;
const trigger = () => within(bar()).getByRole("button", { name: "Venue" });

beforeEach(() => {
    nav.search = "";
    nav.pathname = "/hospitality/kitchen";
    nav.pushed = [];
    server.venues = [
        { id: A, name: "Bar Centro" },
        { id: B, name: "Bar Playa" }
    ];
    server.locked = null;
    server.asked = [];
    server.pages = [];
    window.history.replaceState(null, "", "/hospitality/kitchen");
    freshWebStorage();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement
    ) {
        const size = this.isConnected ? { width: 300, height: 288 } : { width: 0, height: 0 };
        return {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: size.width,
            bottom: size.height,
            ...size,
            toJSON: () => ({})
        };
    });
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

describe("the venue picker in the app bar", () => {
    it("sits in the bar beside the app switcher, and behind the bar's own button for a narrow bar", async () => {
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        // Inline from the bar's md width; under it, the bar's compact button naming the venue.
        expect(bar().querySelector("[data-header-scopes-inline]")!.contains(trigger())).toBe(true);
        const narrow = bar().querySelector<HTMLElement>("[data-header-scopes-trigger]")!;
        expect(narrow.textContent).toBe("Bar Centro");
        // No copy of its own at the top of the page.
        expect(document.querySelector("[data-venue-picker-page]")).toBeNull();
        await act(async () => fireEvent.click(narrow));
        const sheet = await screen.findByRole("dialog");
        expect(within(sheet).getByRole("button", { name: "Venue" }).textContent).toContain(
            "Bar Centro"
        );
    });

    it("names the venue the server says the screen is on, not the address taken at its word", async () => {
        nav.search = "venue=0190f0a0-0000-7000-8000-000000000999";
        window.history.replaceState(null, "", `/hospitality/kitchen?${nav.search}`);
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        expect(server.asked).toEqual(["0190f0a0-0000-7000-8000-000000000999"]);
        // A venue that is not there is never kept as the pick.
        expect(window.localStorage.getItem(KEY)).toBeNull();
    });

    it("opens from the keyboard, searches on the server and moves the address to the venue picked", async () => {
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        fireEvent.keyDown(trigger(), { key: "ArrowDown" });
        const menu = await screen.findByRole("menu");
        expect(await within(menu).findByText("Bar Playa")).toBeTruthy();
        const search = within(menu).getByPlaceholderText("Search venues");
        fireEvent.change(search, { target: { value: "playa" } });
        await waitFor(() =>
            expect(server.pages.some((input) => input.query === "playa")).toBe(true)
        );
        await act(async () => fireEvent.click(within(menu).getByText("Bar Playa")));
        expect(nav.pushed).toEqual([`/hospitality/kitchen?venue=${B}`]);
        // Kept for this tab and for this browser, under this account's key.
        expect(window.sessionStorage.getItem(KEY)).toBe(JSON.stringify(B));
        expect(window.localStorage.getItem(KEY)).toBe(JSON.stringify(B));
    });

    it("says so when nothing matches the search", async () => {
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        fireEvent.keyDown(trigger(), { key: "ArrowDown" });
        const menu = await screen.findByRole("menu");
        fireEvent.change(within(menu).getByPlaceholderText("Search venues"), {
            target: { value: "nowhere" }
        });
        // Said on the list and to a screen reader.
        expect((await within(menu).findAllByText("No venue matches")).length).toBeGreaterThan(0);
    });

    it("offers a manager New venue, last and with the shared +, which opens the dialog over the open screen", async () => {
        nav.search = "x=1";
        page(true);
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        fireEvent.keyDown(trigger(), { key: "ArrowDown" });
        const menu = await screen.findByRole("menu");
        expect(await within(menu).findByText("Bar Playa")).toBeTruthy();
        // After every venue, as Deploy's New project is after every project (owner, 2026-12-02).
        const entries = within(menu).getAllByRole("menuitem");
        const created = entries[entries.length - 1]!;
        expect(created.textContent).toBe("New venue");
        expect(entries.map((entry) => entry.textContent)).toEqual([
            "Bar Centro",
            "Bar Playa",
            "New venue"
        ]);
        // The + every picker's New entry has, drawn by the same component.
        expect(created.querySelector("svg")?.outerHTML).toBe(sharedPlus());
        // Searching does not hide it: it is not a venue that has to match.
        fireEvent.change(within(menu).getByPlaceholderText("Search venues"), {
            target: { value: "playa" }
        });
        await waitFor(() =>
            expect(
                within(menu)
                    .getAllByRole("menuitem")
                    .map((entry) => entry.textContent)
            ).toEqual(["Bar Playa", "New venue"])
        );
        await act(async () => fireEvent.click(within(menu).getByText("New venue")));
        expect(nav.pushed).toEqual(["/hospitality/kitchen?x=1&new=venue"]);
        expect(NEW_VENUE_OPTION).not.toMatch(/^[0-9a-f-]{36}$/);
    });

    it("does not offer New venue to a waiter", async () => {
        page(false);
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        fireEvent.keyDown(trigger(), { key: "ArrowDown" });
        const menu = await screen.findByRole("menu");
        expect(await within(menu).findByText("Bar Playa")).toBeTruthy();
        expect(within(menu).queryByText("New venue")).toBeNull();
    });

    it("starts a tab on its own last pick before the browser's", async () => {
        window.localStorage.setItem(KEY, JSON.stringify(A));
        window.sessionStorage.setItem(KEY, JSON.stringify(B));
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Playa"));
        expect(server.asked).toEqual([B]);
    });
});

describe("after the venue is renamed in Settings (BUG-0331)", () => {
    it("names it the new way at once, in the bar, the list and the kept pick", async () => {
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        // The list was read once under the old name: it is cached for the next open.
        fireEvent.keyDown(trigger(), { key: "ArrowDown" });
        expect(await within(await screen.findByRole("menu")).findByText("Bar Centro")).toBeTruthy();
        fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
        server.venues = [
            { id: A, name: "Bar Centro Nuevo" },
            { id: B, name: "Bar Playa" }
        ];
        const asked = server.asked.length;
        act(() => announceVenueSaved({ id: A, name: "Bar Centro Nuevo" }));
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro Nuevo"));
        // No second trip to the server for the name, and the copy a new tab starts from is the new one.
        expect(server.asked.length).toBe(asked);
        expect(window.sessionStorage.getItem("hospitality:venue-pick")).toContain(
            "Bar Centro Nuevo"
        );
        // The list is read again rather than drawn from the cache that still had the old name.
        const pagesBefore = server.pages.length;
        fireEvent.keyDown(trigger(), { key: "ArrowDown" });
        const menu = await screen.findByRole("menu");
        expect(await within(menu).findByText("Bar Centro Nuevo")).toBeTruthy();
        expect(server.pages.length).toBeGreaterThan(pagesBefore);
    });

    it("leaves the bar alone when another venue is renamed", async () => {
        page();
        await waitFor(() => expect(trigger().textContent).toContain("Bar Centro"));
        act(() => announceVenueSaved({ id: B, name: "Bar Playa Sur" }));
        expect(trigger().textContent).toContain("Bar Centro");
        expect(trigger().textContent).not.toContain("Playa");
    });
});

describe("on a linked device", () => {
    it("shows its venue's name and nothing to open, whatever the address asks for", async () => {
        server.locked = { id: B, name: "Bar Playa" };
        nav.search = `venue=${A}`;
        window.history.replaceState(null, "", `/hospitality/kitchen?${nav.search}`);
        page(true);
        await waitFor(() => expect(bar().textContent).toContain("Bar Playa"));
        expect(within(bar()).queryByRole("button")).toBeNull();
        expect(bar().querySelector("[data-venue-locked]")?.getAttribute("aria-label")).toBe(
            "Venue: Bar Playa"
        );
        expect(document.querySelectorAll("[role=menu]")).toHaveLength(0);
        // Its pick is never written: it keeps to the venue it was linked to.
        expect(window.localStorage.getItem(KEY)).toBeNull();
    });
});

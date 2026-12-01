// @vitest-environment jsdom

/**
 * BUG-0194: the owner of several venues could not see where to choose between
 * them. Hospitality's rail opens with a venue switcher: it names the open
 * venue, lists every one (searchable when there are many) as links that carry
 * `?venue=`, ends with "New venue" for a manager, and is not drawn for a linked
 * device. The rail's own links carry the choice on.
 */

import { withMessages } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";

const nav = vi.hoisted(() => ({ search: "", pathname: "/hospitality/kitchen" }));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {} }),
    usePathname: () => nav.pathname,
    useSearchParams: () => new URLSearchParams(nav.search)
}));
vi.mock("@/app/(app)/launcher-waiting-actions", () => ({ markLauncherReadAction: async () => ({}) }));
vi.mock("@/components/notifications/notifications-provider", () => ({
    useHoldConversationNotices: () => () => ({ settle: () => undefined, abandon: () => undefined })
}));

const { POLARIS_APPS, APP_RAIL_SWITCHERS } = await import("@/lib/apps");
const { AppSidebar } = await import("@/components/app-sidebar");
const { RailSwitcher, currentChoice } = await import("@/components/rail-switcher");

const A = "0190f0a0-0000-7000-8000-00000000000a";
const B = "0190f0a0-0000-7000-8000-00000000000b";
const KEY = "hospitality:venue:user-1";
const config = APP_RAIL_SWITCHERS.hospitality!;

function answer(body: Record<string, unknown>) {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
}

const venues = (count: number) => [{ id: A, name: "Bar Centro" }, { id: B, name: "Bar Playa" }, ...Array.from({ length: Math.max(0, count - 2) }, (_, i) => ({ id: `0190f0a0-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`, name: `Branch ${i + 1}` }))];

async function open() {
    const user = userEvent.setup();
    const trigger = await screen.findByRole("button", { name: /Venue:/ });
    await user.click(trigger);
    return screen.findByRole("menu");
}

beforeEach(() => {
    nav.search = "";
    nav.pathname = "/hospitality/kitchen";
    window.localStorage.clear();
    window.sessionStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("the venue switcher in Hospitality's rail", () => {
    it("names the first venue when nothing was picked, and lists every venue as a link carrying ?venue=", async () => {
        answer({ locked: false, items: venues(2), remember: KEY, create: null });
        render(withMessages(<RailSwitcher config={config} />));
        const menu = await open();
        expect(screen.getByRole("button", { name: "Venue: Bar Centro", hidden: true })).toBeTruthy();
        const links = within(menu).getAllByRole("menuitem");
        expect(links.map((link) => link.getAttribute("href"))).toEqual([`/hospitality/kitchen?venue=${A}`, `/hospitality/kitchen?venue=${B}`]);
        // Not a manager: no way to make one.
        expect(within(menu).queryByText("New venue")).toBeNull();
        expect(document.querySelector("select")).toBeNull();
    });

    it("lets the address win over the pick remembered on this browser", async () => {
        window.localStorage.setItem(KEY, JSON.stringify(A));
        nav.search = `venue=${B}`;
        answer({ locked: false, items: venues(2), remember: KEY, create: null });
        render(withMessages(<RailSwitcher config={config} />));
        expect(await screen.findByRole("button", { name: "Venue: Bar Playa" })).toBeTruthy();
        // The address is the latest pick, so it is what a bare address opens next time.
        await waitFor(() => expect(window.localStorage.getItem(KEY)).toBe(JSON.stringify(B)));
    });

    it("falls back to the remembered pick when the address names none", async () => {
        window.localStorage.setItem(KEY, JSON.stringify(B));
        answer({ locked: false, items: venues(2), remember: KEY, create: null });
        render(withMessages(<RailSwitcher config={config} />));
        expect(await screen.findByRole("button", { name: "Venue: Bar Playa" })).toBeTruthy();
        expect(currentChoice(venues(2), "not-a-venue", B)).toBe(B);
        expect(currentChoice(venues(2), null, "gone")).toBe(A);
    });

    it("ends with New venue for a manager, on the screen that is open", async () => {
        nav.search = `venue=${A}`;
        answer({ locked: false, items: venues(1).slice(0, 1), remember: KEY, create: "new=venue" });
        render(withMessages(<RailSwitcher config={config} />));
        // One venue: still named, still a way to make the second.
        const menu = await open();
        expect(screen.getByRole("button", { name: "Venue: Bar Centro", hidden: true })).toBeTruthy();
        const create = within(menu).getByText("New venue").closest("a");
        expect(create?.getAttribute("href")).toBe(`/hospitality/kitchen?venue=${A}&new=venue`);
    });

    it("searches the list once there are many venues", async () => {
        answer({ locked: false, items: venues(12), remember: KEY, create: null });
        render(withMessages(<RailSwitcher config={config} />));
        const menu = await open();
        expect(within(menu).getAllByRole("menuitem")).toHaveLength(12);
        const user = userEvent.setup();
        await user.type(within(menu).getByPlaceholderText("Search venues"), "playa");
        expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Bar Playa"]);
    });

    it("draws nothing for a linked device, which stays on its own venue", async () => {
        const fetcher = answer({ locked: true, items: [], remember: null, create: null });
        render(withMessages(<RailSwitcher config={config} />));
        await waitFor(() => expect(fetcher).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(screen.queryByRole("button", { name: /Venue/ })).toBeNull();
    });

    it("sits at the top of the rail, whose links carry the venue in the address", async () => {
        nav.search = `venue=${B}`;
        answer({ locked: false, items: venues(2), remember: KEY, create: "new=venue" });
        const { container } = render(
            withMessages(<AppSidebar appIds={POLARIS_APPS.map((app) => app.id)} held={["hospitality.manage"]} installed={["hospitality"]} />)
        );
        await screen.findByRole("button", { name: "Venue: Bar Playa" });
        const nav0 = container.querySelector("nav")!;
        expect(nav0.firstElementChild?.getAttribute("data-rail-switcher")).toBe("venue");
        await waitFor(() => expect(container.querySelector(`a[href="/hospitality/till?venue=${B}"]`)).toBeTruthy());
        expect(container.querySelector(`a[href="/hospitality?venue=${B}"]`)).toBeTruthy();
    });

    it("is only on an app that declares one", async () => {
        nav.pathname = "/drive";
        const fetcher = answer({ locked: false, items: venues(2), remember: KEY, create: null });
        render(withMessages(<AppSidebar appIds={POLARIS_APPS.map((app) => app.id)} />));
        expect(screen.queryByRole("button", { name: /Venue/ })).toBeNull();
        expect(fetcher).not.toHaveBeenCalled();
    });
});

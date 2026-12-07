// @vitest-environment jsdom
/**
 * Taking an order on a phone the way handhelds of the trade do it: the table
 * opens on its categories as tiles, a tile opens that category's products, a
 * product with a cooking point asks for it, and the waiter lands back on the
 * products with the order bar under them counting the new line and its total.
 * The bar opens the whole order; "All categories" goes back to the tiles.
 *
 * jsdom draws no CSS, so what a phone hides is read off the `max-sm:hidden`
 * and `hidden` classes; the widths themselves were measured in Chromium.
 */

import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-00000000e001";

const state = vi.hoisted(() => ({ params: new URLSearchParams("table=1") }));

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        imageCropper: { ImageCropDialog: () => null },
        filePicker: { useChooseFiles: () => () => undefined }
    }
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => state.params, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join("|")}` : key),
    useHospitalityLocale: () => "en-US",
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined, useHospitalityMode: () => ["standard", () => undefined] }));
vi.mock("@polaris-app/hospitality/src/screens/station-messages", () => ({ useFloorMessages: () => [[], () => undefined], MessageStrip: () => null, MessageButton: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/guest-requests", () => ({ GuestRequests: () => null, waitingTables: () => new Set() }));

const cooking = { id: "point", name: "Cooking point", min: 1, max: 1, options: [{ id: "rare", name: "Rare", price: 0 }, { id: "medium", name: "Medium", price: 0 }] };
const product = (id: string, categoryId: string, name: string, price: number, modifiers: unknown[] = []) => ({ id, categoryId, name, price, taxRateBp: 1000, allergens: [], available: true, modifiers, description: "", sku: null, station: null, imageUrl: null });
const menu = {
    venueId: VENUE,
    venues: [{ id: VENUE, currency: "EUR", pricesIncludeTax: true, tenders: [] }],
    categories: [
        { id: "c-drinks", name: "Refrescos", color: "sky", station: "bar" },
        { id: "c-meat", name: "Carnes", color: "red", station: "kitchen" }
    ],
    products: [product("p-cola", "c-drinks", "Cola", 250), product("p-water", "c-drinks", "Agua", 150), product("p-steak", "c-meat", "Entrecot", 2290, [cooking])]
};
const service = {
    rooms: [{ id: "dining", name: "Sala", areaId: null, tables: [{ id: "t1", roomId: "dining", name: "1", x: 1, y: 1, width: 2, height: 2, shape: "square", seats: 2, dirtySince: null }] }],
    orders: [],
    pickups: [],
    areas: [],
    deliveryTerms: null,
    manualOffers: [],
    offerCodes: false,
    tillOpen: true
};

vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ readServiceScreenAction: vi.fn(async () => ({ ok: true, menu, service, me: null })) }));
vi.mock("@polaris-app/hospitality/src/actions/rooms", () => ({ addRoomAction: vi.fn(), orderRoomsAction: vi.fn(), deleteRoomAction: vi.fn() }));

const { ServiceScreen } = await import("@polaris-app/hospitality/src/screens/service-screen");

afterEach(cleanup);
beforeEach(() => {
    state.params = new URLSearchParams("table=1");
    globalThis.localStorage?.clear?.();
});

const tiles = () => document.querySelector<HTMLElement>("[data-pda-categories]")!;
const crumb = () => document.querySelector<HTMLElement>("[data-pda-crumb]")!;
const grid = () => document.querySelector<HTMLElement>("[data-touch-grid]")!;
const bar = () => document.querySelector<HTMLElement>("[data-order-bar]");
const lines = () => screen.getByRole("list", { name: "order.lines" });
const phoneHides = (el: Element) => el.className.split(/\s+/).some((c) => c === "max-sm:hidden" || c === "hidden");

async function openTable() {
    render(<ServiceScreen manager={false} />);
    await screen.findByText("floor.table 1");
}

describe("hospitality phone ordering", () => {
    it("opens a table on its categories as tiles, with the products and the chips row out of a phone's way", async () => {
        await openTable();
        expect(phoneHides(tiles())).toBe(false);
        expect(within(tiles()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Refrescosorder.productCount:2", "Carnesorder.productCount:1"]);
        expect(phoneHides(grid())).toBe(true);
        expect(phoneHides(crumb())).toBe(true);
        const chips = [...document.querySelectorAll("[role=group][aria-label='menu.categories']")].find((g) => !g.hasAttribute("data-pda-categories"))!;
        expect(phoneHides(chips)).toBe(true);
        // The order is one tap away from the start, and the full sums and secondary actions wait inside it.
        expect(bar()?.getAttribute("aria-label")).toMatch(/^order\.orderBar:0\|/);
        expect(phoneHides(lines())).toBe(true);
    });

    it("goes category -> product -> cooking point -> back to the products, and the bar counts the line", async () => {
        await openTable();
        fireEvent.click(within(tiles()).getByRole("button", { name: /Carnes/ }));
        expect(phoneHides(tiles())).toBe(true);
        expect(phoneHides(crumb())).toBe(false);
        expect(within(crumb()).getByText("Carnes")).toBeTruthy();
        expect(phoneHides(grid())).toBe(false);

        fireEvent.click(within(grid()).getByRole("button", { name: /Entrecot/ }));
        const dialog = await screen.findByRole("dialog");
        const add = within(dialog).getByRole("button", { name: /order\.add/ });
        expect((add as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(within(dialog).getByRole("button", { name: /Medium/ }));
        expect((add as HTMLButtonElement).disabled).toBe(false);
        fireEvent.click(add);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        // Back on the same category's products, ready for the next one.
        expect(phoneHides(grid())).toBe(false);
        expect(within(crumb()).getByText("Carnes")).toBeTruthy();
        expect(bar()?.getAttribute("aria-label")).toMatch(/^order\.orderBar:1\|/);
        expect(bar()?.textContent).toContain("22.90");
    });

    it("opens the whole order from the bar and goes back to the menu where the waiter was", async () => {
        await openTable();
        fireEvent.click(within(tiles()).getByRole("button", { name: /Refrescos/ }));
        fireEvent.click(within(grid()).getByRole("button", { name: /Cola/ }));
        fireEvent.click(within(grid()).getByRole("button", { name: /Cola/ }));
        expect(bar()?.getAttribute("aria-label")).toMatch(/^order\.orderBar:1\|/);

        fireEvent.click(bar()!);
        expect(phoneHides(lines())).toBe(false);
        expect(within(lines()).getByText("Cola")).toBeTruthy();
        expect(phoneHides(grid())).toBe(true);
        expect(bar()).toBeNull();
        expect(screen.getByTestId("order-total").textContent).toContain("5.00");

        fireEvent.click(screen.getByRole("button", { name: "order.showMenu" }));
        expect(phoneHides(grid())).toBe(false);
        expect(within(crumb()).getByText("Refrescos")).toBeTruthy();

        fireEvent.click(within(crumb()).getByRole("button", { name: /order\.categoriesBack/ }));
        expect(phoneHides(tiles())).toBe(false);
        expect(phoneHides(grid())).toBe(true);
    });

    it("searches the whole menu from the tiles, without a category open", async () => {
        await openTable();
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "agua" } });
        expect(phoneHides(tiles())).toBe(true);
        expect(phoneHides(grid())).toBe(false);
        expect([...grid().querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual([expect.stringContaining("Agua")]);
    });

    it("puts the next product on as many times as the strip says, then goes back to one", async () => {
        await openTable();
        fireEvent.click(within(tiles()).getByRole("button", { name: /Refrescos/ }));
        const strip = screen.getByRole("group", { name: "order.quantityNext" });
        fireEvent.click(within(strip).getByRole("button", { name: "order.quantityTimes:3" }));
        fireEvent.click(within(grid()).getByRole("button", { name: /Cola/ }));
        expect(within(strip).getByRole("button", { name: "order.quantityTimes:1" }).getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(within(grid()).getByRole("button", { name: /Cola/ }));
        // 3 + 1 Colas at 2.50: one line of four, 10.00 in whole cents.
        fireEvent.click(bar()!);
        expect(screen.getByTestId("order-total").textContent).toContain("10.00");
        expect(within(lines()).getByText("4")).toBeTruthy();
    });

    it("chooses an item on the check and duplicates, notes and removes it from the action bar", async () => {
        await openTable();
        fireEvent.click(within(tiles()).getByRole("button", { name: /Refrescos/ }));
        fireEvent.click(within(grid()).getByRole("button", { name: /Cola/ }));
        const actions = screen.getByRole("navigation", { name: "orderActions.bar" });
        const action = (id: string) => actions.querySelector<HTMLElement>(`[data-bar-action="${id}"]`)!;
        // Nothing chosen: the line actions are there, off, and say why.
        expect(action("remove").getAttribute("aria-disabled")).toBe("true");
        expect(action("remove").getAttribute("title")).toBe("orderActions.chooseLine");
        expect(action("charge")).toBeNull();
        expect(action("send").getAttribute("aria-disabled")).toBeNull();
        fireEvent.click(within(lines()).getByText("Cola"));
        expect(action("remove").getAttribute("aria-disabled")).toBeNull();
        fireEvent.click(action("duplicate"));
        expect(within(lines()).getAllByText("Cola")).toHaveLength(2);
        // The copy is chosen: its notes open beside the check.
        fireEvent.click(action("notes"));
        const sheet = await screen.findByRole("dialog");
        fireEvent.click(within(sheet).getByRole("radio", { name: "order.courses.2" }));
        fireEvent.click(within(sheet).getByRole("button", { name: /order\.quickNote\.noIce/ }));
        fireEvent.click(within(sheet).getByRole("button", { name: /kitchenNotes\.hold/ }));
        fireEvent.click(within(sheet).getByRole("button", { name: /kitchenNotes\.done/ }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(within(lines()).getByText("kitchenNotes.hold · order.quickNote.noIce")).toBeTruthy();
        fireEvent.click(action("remove"));
        expect(within(lines()).getAllByText("Cola")).toHaveLength(1);
        expect(within(lines()).queryByText(/kitchenNotes\.hold/)).toBeNull();
        // The round itself comes off with Remove all.
        fireEvent.click(action("removeAll"));
        expect(within(lines()).queryByText("Cola")).toBeNull();
    });
});

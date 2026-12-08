// @vitest-environment jsdom
/**
 * Taking an order on a phone the way restaurant handhelds do it: three tabs
 * (Table, Products, Order), a strip of categories in their own colors, and
 * the products as big tiles - the photo filling the tile, or the category's
 * icon and color with the name large when there is none - where one tap adds.
 * The Order tab counts the lines; the header carries the total.
 *
 * jsdom draws no CSS, so what a phone hides is read off the `max-sm:hidden`
 * and `hidden` classes; the widths themselves were measured in Chromium.
 */

import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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
        { id: "c-drinks", name: "Refrescos", color: "sky", station: "bar", icon: "cup-soda" },
        { id: "c-meat", name: "Carnes", color: "red", station: "kitchen" }
    ],
    products: [{ ...product("p-cola", "c-drinks", "Cola", 250), imageUrl: "/media/cola.webp" }, product("p-water", "c-drinks", "Agua", 150), product("p-steak", "c-meat", "Entrecot", 2290, [cooking])]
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

const tabs = () => screen.getByRole("tablist", { name: "pda.tabs" });
const tab = (pane: string) => within(tabs()).getByRole("tab", { name: new RegExp(`pda\\.${pane}`) });
const chips = () => document.querySelector<HTMLElement>("[data-category-chips]")!;
const grid = () => document.querySelector<HTMLElement>("[data-touch-grid]")!;
const lines = () => screen.getByRole("list", { name: "order.lines" });
const tile = (name: RegExp) => within(grid()).getByRole("button", { name });
const count = () => tab("order").querySelector("[data-pda-count]")?.textContent ?? "0";
/** What a phone hides: the element or any parent carries `max-sm:hidden` or `hidden`. */
const phoneHides = (el: Element | null): boolean => {
    for (let node = el; node; node = node.parentElement) {
        if (node.className && typeof node.className === "string" && node.className.split(/\s+/).some((c) => c === "max-sm:hidden" || c === "hidden")) return true;
    }
    return false;
};

async function openTable() {
    render(<ServiceScreen manager={false} />);
    await screen.findByText("floor.table 1");
}

describe("hospitality phone ordering", () => {
    it("opens a table on Products: three tabs, the colored chips and the first category's tiles", async () => {
        await openTable();
        expect(within(tabs()).getAllByRole("tab").map((t) => t.getAttribute("data-pda-tab"))).toEqual(["table", "products", "order"]);
        expect(tab("products").getAttribute("aria-selected")).toBe("true");
        expect(phoneHides(chips())).toBe(false);
        const [drinks, meat] = within(chips()).getAllByRole("button");
        // Color and text: every chip names its category, and the open one is pressed.
        expect(drinks!.textContent).toBe("Refrescos");
        expect(drinks!.getAttribute("aria-pressed")).toBe("true");
        expect(meat!.getAttribute("aria-pressed")).toBe("false");
        expect(drinks!.style.backgroundColor).not.toBe(meat!.style.backgroundColor);
        expect(phoneHides(grid())).toBe(false);
        expect([...grid().querySelectorAll("[data-product-tile]")].map((b) => b.getAttribute("title"))).toEqual(["Cola", "Agua"]);
        expect(phoneHides(lines())).toBe(true);
        expect(count()).toBe("0");
    });

    it("adds with one tap, asks a cooking point only when the product has one, and counts on the Order tab", async () => {
        await openTable();
        fireEvent.click(tile(/Cola/));
        expect(count()).toBe("1");
        fireEvent.click(within(chips()).getByRole("button", { name: /Carnes/ }));
        expect(within(chips()).getByRole("button", { name: /Carnes/ }).getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(tile(/Entrecot/));
        const dialog = await screen.findByRole("dialog");
        const add = within(dialog).getByRole("button", { name: /order\.add/ });
        expect((add as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(within(dialog).getByRole("button", { name: /Medium/ }));
        fireEvent.click(add);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        // Back on the same category's products, ready for the next one; the header carries the total.
        expect(phoneHides(grid())).toBe(false);
        expect(count()).toBe("2");
        expect(screen.getByTestId("order-total-head").textContent).toContain("25.40");
    });

    it("moves between Table, Products and Order, keeping the category the waiter was in", async () => {
        await openTable();
        fireEvent.click(within(chips()).getByRole("button", { name: /Refrescos/ }));
        fireEvent.click(tile(/Cola/));
        fireEvent.click(tile(/Cola/));

        fireEvent.click(tab("order"));
        expect(tab("order").getAttribute("aria-selected")).toBe("true");
        expect(phoneHides(lines())).toBe(false);
        expect(within(lines()).getByText("Cola")).toBeTruthy();
        expect(phoneHides(grid())).toBe(true);
        expect(phoneHides(chips())).toBe(true);
        expect(phoneHides(screen.getByTestId("order-total"))).toBe(false);
        expect(screen.getByTestId("order-total").textContent).toContain("5.00");

        fireEvent.click(tab("table"));
        expect(phoneHides(screen.getByRole("button", { name: "order.moreGuests" }))).toBe(false);
        expect(phoneHides(grid())).toBe(true);
        expect(phoneHides(lines())).toBe(true);

        fireEvent.click(tab("products"));
        expect(phoneHides(screen.getByRole("button", { name: "order.moreGuests" }))).toBe(true);
        expect(phoneHides(grid())).toBe(false);
        expect(within(chips()).getByRole("button", { name: /Refrescos/ }).getAttribute("aria-pressed")).toBe("true");
    });

    it("moves between the tabs with the arrow keys", async () => {
        await openTable();
        fireEvent.keyDown(tab("products"), { key: "ArrowRight" });
        expect(tab("order").getAttribute("aria-selected")).toBe("true");
        expect(document.activeElement).toBe(tab("order"));
        fireEvent.keyDown(tab("order"), { key: "ArrowRight" });
        expect(tab("table").getAttribute("aria-selected")).toBe("true");
        fireEvent.keyDown(tab("table"), { key: "ArrowLeft" });
        expect(tab("order").getAttribute("aria-selected")).toBe("true");
    });

    it("searches the whole menu, whatever category is open", async () => {
        await openTable();
        fireEvent.change(screen.getByRole("searchbox", { name: "search.label" }), { target: { value: "entre" } });
        expect([...grid().querySelectorAll("[data-product-tile]")].map((b) => b.getAttribute("title"))).toEqual(["Entrecot"]);
        expect(within(chips()).getAllByRole("button").every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
    });

    it("puts the next product on as many times as the strip says, then goes back to one", async () => {
        await openTable();
        const strip = screen.getByRole("group", { name: "order.quantityNext" });
        fireEvent.click(within(strip).getByRole("button", { name: "order.quantityTimes:3" }));
        fireEvent.click(tile(/Cola/));
        expect(within(strip).getByRole("button", { name: "order.quantityTimes:1" }).getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(tile(/Cola/));
        // 3 + 1 Colas at 2.50: one line of four, 10.00 in whole cents.
        fireEvent.click(tab("order"));
        expect(screen.getByTestId("order-total").textContent).toContain("10.00");
        expect(within(lines()).getByText("4")).toBeTruthy();
    });

    it("chooses an item on the check and duplicates, notes and removes it from the action bar", async () => {
        const user = userEvent.setup();
        await openTable();
        fireEvent.click(tile(/Cola/));
        const actions = screen.getByRole("navigation", { name: "orderActions.bar" });
        const action = (id: string) => actions.querySelector<HTMLElement>(`[data-bar-action="${id}"]`)!;
        // Duplicate, notes and remove-all live under More, beside the line actions.
        const more = async (id: string) => {
            await user.click(action("more"));
            await user.click(document.querySelector<HTMLElement>(`[role="menuitem"][data-bar-action="${id}"]`)!);
        };
        // Nothing chosen: the line actions are there, off, and say why.
        expect(action("remove").getAttribute("aria-disabled")).toBe("true");
        expect(action("remove").getAttribute("title")).toBe("orderActions.chooseLine");
        // Send leads, and Charge stays where it is: with new items on the check it sends them first.
        expect(action("charge").getAttribute("aria-disabled")).toBeNull();
        expect(action("send").getAttribute("aria-disabled")).toBeNull();
        expect(action("duplicate")).toBeNull();
        fireEvent.click(within(lines()).getByText("Cola"));
        expect(action("remove").getAttribute("aria-disabled")).toBeNull();
        await more("duplicate");
        expect(within(lines()).getAllByText("Cola")).toHaveLength(2);
        // The copy is chosen: its notes open beside the check.
        await more("notes");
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
        await more("removeAll");
        await waitFor(() => expect(within(lines()).queryByText("Cola")).toBeNull());
    });
});

describe("hospitality product tiles", () => {
    it("fills a tile with the product's photo, sized and lazy, the name on a band under it", async () => {
        await openTable();
        const cola = tile(/Cola/);
        expect(cola.getAttribute("data-product-tile")).toBe("photo");
        const img = cola.querySelector("img")!;
        expect(img.getAttribute("src")).toBe("/media/cola.webp");
        expect(img.getAttribute("loading")).toBe("lazy");
        expect([img.getAttribute("width"), img.getAttribute("height")]).toEqual(["320", "240"]);
        // The box keeps its shape before the photo arrives: no layout shift.
        expect(img.parentElement!.className).toContain("aspect-[4/3]");
        expect(cola.textContent).toContain("Cola");
    });

    it("draws the category's icon and color with the name large when there is no photo, or the photo fails", async () => {
        await openTable();
        const water = tile(/Agua/);
        expect(water.getAttribute("data-product-tile")).toBe("plain");
        expect(water.querySelector("img")).toBeNull();
        expect(water.querySelector("svg")).not.toBeNull();
        expect(water.style.backgroundColor).not.toBe("");
        expect(water.textContent).toContain("Agua");

        fireEvent.error(tile(/Cola/).querySelector("img")!);
        const cola = tile(/Cola/);
        expect(cola.getAttribute("data-product-tile")).toBe("plain");
        expect(cola.querySelector("img")).toBeNull();
        expect(cola.querySelector("svg")).not.toBeNull();
        expect(cola.textContent).toContain("Cola");
    });
});

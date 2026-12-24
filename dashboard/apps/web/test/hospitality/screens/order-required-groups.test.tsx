// @vitest-environment jsdom
/**
 * The waiter's side of modifier groups and line notes: a product built from
 * the editor's Sides and Without templates will not go on the check until the
 * side is picked, a removal prints as "without", an Other asks for its words,
 * and the chosen line carries its own Note button.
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

// What the editor's Sides and Without templates make: one side that has to be picked, and up to four things left out.
const sides = { id: "sides", name: "Side", min: 1, max: 1, options: [{ id: "fries", name: "Fries", price: 0 }, { id: "salad", name: "Salad", price: 0 }] };
const leaveOut = {
    id: "without",
    name: "Leave out",
    min: 0,
    max: 4,
    options: [{ id: "onion", name: "Onion", price: 0, remove: true }, { id: "pickle", name: "Pickle", price: 0, remove: true }, { id: "other", name: "Other", price: 0, other: true }]
};
const product = (id: string, categoryId: string, name: string, price: number, modifiers: unknown[] = []) => ({ id, categoryId, name, price, taxRateBp: 1000, allergens: [], available: true, modifiers, description: "", sku: null, station: null, imageUrl: null });
const menu = {
    venueId: VENUE,
    venues: [{ id: VENUE, currency: "EUR", pricesIncludeTax: true, tenders: [] }],
    categories: [{ id: "c-food", name: "Burgers", color: "red", station: "kitchen" }],
    products: [product("p-burger", "c-food", "Burger", 1200, [sides, leaveOut]), product("p-nachos", "c-food", "Nachos", 600)]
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

const grid = () => document.querySelector<HTMLElement>("[data-touch-grid]")!;
const lines = () => screen.getByRole("list", { name: "order.lines" });
const tile = (name: RegExp) => within(grid()).getByRole("button", { name });
const noteButtons = () => [...lines().querySelectorAll<HTMLElement>("[data-line-note]")];

async function openTable() {
    render(<ServiceScreen manager={false} />);
    await screen.findByText("floor.table 1");
}

async function addBurgerWith(side: RegExp) {
    fireEvent.click(tile(/Burger/));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: side }));
    fireEvent.click(within(dialog).getByRole("button", { name: /order\.add/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("hospitality required modifier groups", () => {
    it("holds Add until the required side is picked, whatever is left out, and prints both on the line", async () => {
        await openTable();
        fireEvent.click(tile(/Burger/));
        const dialog = await screen.findByRole("dialog");
        const add = within(dialog).getByRole("button", { name: /order\.add/ }) as HTMLButtonElement;
        // The legend says how many each group takes.
        expect(within(dialog).getByText("order.pick:1")).toBeTruthy();
        expect(within(dialog).getByText("order.upTo:4")).toBeTruthy();
        expect(add.disabled).toBe(true);
        // A removal reads as "without", and alone does not satisfy the side.
        const onion = within(dialog).getByRole("button", { name: /extras\.without:Onion/ });
        fireEvent.click(onion);
        expect(onion.getAttribute("aria-pressed")).toBe("true");
        expect(add.disabled).toBe(true);
        fireEvent.click(within(dialog).getByRole("button", { name: /^Fries/ }));
        expect(add.disabled).toBe(false);
        fireEvent.click(add);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        // Extras print in the order they were tapped.
        expect(within(lines()).getByText("extras.without:Onion · Fries")).toBeTruthy();
    });

    it("asks for the words of an Other and will not add it blank", async () => {
        await openTable();
        fireEvent.click(tile(/Burger/));
        const dialog = await screen.findByRole("dialog");
        const add = within(dialog).getByRole("button", { name: /order\.add/ }) as HTMLButtonElement;
        fireEvent.click(within(dialog).getByRole("button", { name: /^Salad/ }));
        expect(add.disabled).toBe(false);
        fireEvent.click(within(dialog).getByRole("button", { name: /^Other/ }));
        expect(add.disabled).toBe(true);
        expect(within(dialog).getByText("extras.otherMissing")).toBeTruthy();
        fireEvent.change(within(dialog).getByRole("textbox", { name: "extras.otherText:Other" }), { target: { value: "  no sauce  " } });
        expect(add.disabled).toBe(false);
        fireEvent.click(add);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(within(lines()).getByText("Salad · Other: no sauce")).toBeTruthy();
    });
});

describe("hospitality note on the chosen line", () => {
    it("shows a Note button only on the chosen line, moves it with the choice, and writes the note there", async () => {
        await openTable();
        fireEvent.click(tile(/Nachos/));
        await addBurgerWith(/^Fries/);
        // Nothing chosen: no line carries the button.
        expect(noteButtons()).toHaveLength(0);

        fireEvent.click(within(lines()).getByText("Nachos"));
        expect(noteButtons()).toHaveLength(1);
        expect(screen.getByRole("button", { name: "order.noteLine:Nachos" })).toBeTruthy();

        fireEvent.click(within(lines()).getByText("Burger"));
        expect(noteButtons()).toHaveLength(1);
        expect(screen.queryByRole("button", { name: "order.noteLine:Nachos" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "order.noteLine:Burger" }));
        const sheet = await screen.findByRole("dialog");
        fireEvent.click(within(sheet).getByRole("button", { name: /kitchenNotes\.hold/ }));
        fireEvent.click(within(sheet).getByRole("button", { name: /kitchenNotes\.done/ }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        // The note lands on the Burger, not on the Nachos.
        expect(within(lines()).getByText("Fries · kitchenNotes.hold")).toBeTruthy();
        expect(within(lines()).queryAllByText(/kitchenNotes\.hold/)).toHaveLength(1);
    });
});

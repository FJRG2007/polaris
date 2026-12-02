// @vitest-environment jsdom
/**
 * BUG-0199: deleting a product and a category from the menu screen, rendered
 * through the real screen. Delete is on each editor (a manager's only); it
 * closes the editor and asks in a dialog of its own. The product leaves the
 * screen at once and comes back where it was when the server refuses, with its
 * reason; a category holding products names how many go with it and asks for
 * its name typed; a dish a set menu offers cannot be deleted, and says which.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

const state = vi.hoisted(() => ({
    refuse: false,
    /** While set, the server has not answered yet. */
    hold: null as Promise<void> | null,
    calls: [] as Array<{ action: string; input: unknown }>,
    toasts: [] as Array<{ title: string; body?: string }>,
    menu: null as unknown
}));

vi.mock("@polaris/app-host/client", async () => {
    const { createDisplayFormat, DISPLAY_DEFAULTS } = await import("@polaris/core");
    const known: Record<string, unknown> = {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" },
        runAction: { runAction: async <T,>(call: () => Promise<T>) => call() }
    };
    const nothing = () => null;
    const piece = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : nothing) });
    return { hostUi: new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : piece) }) };
});
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    useToast: () => ({ show: (toast: { title: string; body?: string }) => state.toasts.push(toast) })
}));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    useHospitalityLocale: () => "en-US",
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", async () => {
    const prefs = await import("@polaris-app/hospitality/src/screens/view-prefs");
    return { useHospitalityLive: () => undefined, useHospitalityMode: prefs.useHospitalityMode };
});
vi.mock("@polaris-app/hospitality/src/actions/catalog", () => {
    type Menu = { categories: Array<{ id: string }>; products: Array<{ id: string; categoryId: string }> };
    const record = (action: string) => async (input: { id: string }) => {
        state.calls.push({ action, input });
        await state.hold;
        if (state.refuse) return { ok: false, error: "The set menu Menú del día still offers it." };
        // The server's menu after the delete, as the reload that follows reads it.
        const m = state.menu as Menu;
        const gone = (id: string) => (action === "deleteProduct" ? id === input.id : false);
        state.menu = {
            ...m,
            categories: m.categories.filter((c) => c.id !== input.id),
            products: m.products.filter((p) => !gone(p.id) && p.categoryId !== input.id)
        };
        return { ok: true };
    };
    const known: Record<string, unknown> = {
        readMenuAction: async () => ({ ok: true, menu: state.menu }),
        deleteProductAction: record("deleteProduct"),
        deleteCategoryAction: record("deleteCategory")
    };
    return new Proxy(known, {
        get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : async () => ({ ok: true })),
        has: () => true
    });
});
// The editors' picture and stock fields reach the dashboard's file chooser and stock reads: not what is under test.
vi.mock("@polaris-app/hospitality/src/screens/picture-field", () => ({ PictureField: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/stock-recipes", () => ({ RecipeField: () => null }));
vi.mock("@polaris-app/hospitality/src/actions/pricing", () => ({ setScheduleAction: async () => ({ ok: true }) }));
vi.mock("@polaris-app/hospitality/src/actions/stock", () => new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : async () => ({ ok: true })), has: () => true }));

import { HospitalityScreen } from "@polaris-app/hospitality/src/screens/menu-screen";

const VENUE = {
    id: "venue-1",
    name: "Bar Sol",
    businessName: "",
    taxId: "",
    address: "",
    currency: "EUR",
    footer: "",
    ticketPrefix: "T",
    country: "ES",
    taxRates: null,
    pricesIncludeTax: true,
    cashRoundingCents: 0,
    freeAfterPaying: true,
    voidReasons: [],
    compReasons: [],
    discountLimits: {},
    staffMode: "device",
    tenders: []
};

const SET_DISH = "0196f1d2-0000-7000-8000-000000000002";

function product(id: string, name: string, categoryId: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        categoryId,
        name,
        description: "",
        price: 500,
        menuPrice: 500,
        taxRateBp: 1000,
        ownTaxRateBp: 1000,
        taxClass: null,
        allergens: [],
        sku: null,
        station: null,
        imageUrl: null,
        modifiers: [],
        available: true,
        sold: 0,
        ...extra
    };
}

function menu(withSetMenu = false) {
    return {
        venues: [VENUE],
        venueId: "venue-1",
        categories: [
            { id: "drinks", name: "Drinks", color: "sky", station: "bar" },
            { id: "tapas", name: "Tapas", color: "", station: "kitchen" }
        ],
        products: [
            product("p1", "Caña", "drinks"),
            product(SET_DISH, "Croquetas", "tapas"),
            ...(withSetMenu
                ? [
                      product("p3", "Menú del día", "drinks", {
                          setMenu: { courses: [{ id: "first", name: "Primero", course: 1, picks: 1, required: true, options: [{ productId: SET_DISH, supplement: 0 }] }] }
                      })
                  ]
                : [])
        ]
    };
}

beforeEach(() => {
    state.refuse = false;
    state.hold = null;
    state.calls = [];
    state.toasts = [];
    state.menu = menu();
});
afterEach(cleanup);

/** Opens the editor of the product drawn under `name` and asks to delete it. */
async function askToDelete(name: string) {
    const title = await screen.findByTitle(name);
    const tile = title.closest<HTMLElement>(".rounded-lg.border")!;
    fireEvent.click(within(tile).getByRole("button", { name: "menu.edit" }));
    fireEvent.click(await screen.findByRole("button", { name: "product.delete" }));
    return screen.findByRole("dialog");
}

describe("deleting from the menu (BUG-0199)", () => {
    it("closes the editor, asks, and takes the product off the screen at once", async () => {
        render(<HospitalityScreen manager />);
        const dialog = await askToDelete("Croquetas");
        expect(within(dialog).getByText("product.deleteTitle:Croquetas")).toBeTruthy();
        expect(within(dialog).getByText("product.deleteHint")).toBeTruthy();
        // One dialog at a time: the editor closed when the confirmation opened.
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        let answer = () => undefined as void;
        state.hold = new Promise<void>((resolve) => (answer = resolve));
        fireEvent.click(within(dialog).getByRole("button", { name: "product.delete" }));
        // Gone before the server has answered.
        await waitFor(() => expect(state.calls).toHaveLength(1));
        expect(screen.queryByTitle("Croquetas")).toBeNull();
        await act(async () => answer());
        expect(screen.queryByTitle("Croquetas")).toBeNull();
        expect(state.calls).toEqual([{ action: "deleteProduct", input: { id: SET_DISH } }]);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("puts the product back where it was when the server refuses, and says why", async () => {
        state.refuse = true;
        render(<HospitalityScreen manager />);
        const dialog = await askToDelete("Croquetas");
        fireEvent.click(within(dialog).getByRole("button", { name: "product.delete" }));
        await waitFor(() => expect(state.toasts).toEqual([{ title: "product.deleteFailed", body: "The set menu Menú del día still offers it." }]));
        expect(screen.getByTitle("Croquetas")).toBeTruthy();
    });

    it("will not delete a dish a set menu offers, and names the set menu", async () => {
        state.menu = menu(true);
        render(<HospitalityScreen manager />);
        const dialog = await askToDelete("Croquetas");
        expect(within(dialog).getByText("menu.inSetMenu:Menú del día")).toBeTruthy();
        expect((within(dialog).getByRole("button", { name: "product.delete" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("deletes a category with its products once its name is typed", async () => {
        render(<HospitalityScreen manager />);
        fireEvent.click(await screen.findByRole("button", { name: "Tapas" }));
        fireEvent.click(screen.getByRole("button", { name: "menu.editCategory:Tapas" }));
        fireEvent.click(await screen.findByRole("button", { name: "category.delete" }));
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText("category.deleteWith:1")).toBeTruthy();
        const confirm = within(dialog).getByRole("button", { name: "category.deleteConfirmWith:1" }) as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);
        fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "tapas " } });
        expect(confirm.disabled).toBe(false);
        act(() => confirm.click());
        await waitFor(() => expect(state.calls).toEqual([{ action: "deleteCategory", input: { id: "tapas", withProducts: true } }]));
        expect(screen.queryByRole("button", { name: "Tapas" })).toBeNull();
        expect(screen.queryByTitle("Croquetas")).toBeNull();
        expect(screen.getByTitle("Caña")).toBeTruthy();
    });

    it("offers no delete to a waiter", async () => {
        render(<HospitalityScreen manager={false} />);
        await screen.findByTitle("Croquetas");
        expect(screen.queryAllByRole("button", { name: "menu.edit" })).toHaveLength(0);
        expect(screen.queryByRole("button", { name: /delete/ })).toBeNull();
    });
});

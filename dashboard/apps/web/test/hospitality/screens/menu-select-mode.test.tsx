// @vitest-environment jsdom
/**
 * Picking several items on the menu and changing them together (owner,
 * 2026-12-07, item 3), through the real screen: "Select" from the menu's
 * actions, a tap per item, a toolbar that counts them, and the price or edit
 * dialog opened with exactly the items picked.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

const state = vi.hoisted(() => ({
    refuse: false,
    /** While set, the server has not answered yet. */
    hold: null as Promise<void> | null,
    calls: [] as Array<{ action: string; input: unknown }>,
    toasts: [] as Array<{ title: string; body?: string }>,
    menu: null as unknown,
    opened: null as { dialog: string; ids: string[] } | null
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
    const known: Record<string, unknown> = { readMenuAction: async () => ({ ok: true, menu: state.menu }) };
    return new Proxy(known, {
        get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : async () => ({ ok: true })),
        has: () => true
    });
});
vi.mock("@polaris-app/hospitality/src/screens/catalog-dialogs", async (load) => ({
    ...(await load<object>()),
    BulkPriceDialog: (props: { productIds: ReadonlySet<string> }) => {
        state.opened = { dialog: "prices", ids: [...props.productIds] };
        return <div role="dialog">bulk-prices</div>;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/bulk-edit-dialog", () => ({
    BulkEditDialog: (props: { mode: string; picked: ReadonlySet<string> }) => {
        state.opened = { dialog: props.mode, ids: [...props.picked] };
        return <div role="dialog">bulk-edit</div>;
    }
}));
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
    state.calls = [];
    state.toasts = [];
    state.opened = null;
    state.menu = menu();
});
afterEach(cleanup);

describe("menu select mode", () => {
    it("picks items, counts them, and opens the price and edit dialogs with exactly those", async () => {
        const user = userEvent.setup();
        render(<HospitalityScreen manager />);
        await screen.findByTitle("Caña");
        await user.click(screen.getByRole("button", { name: "menu.moreActions" }));
        await user.click(await screen.findByRole("menuitem", { name: "bulkEdit.select" }));
        const bar = await screen.findByRole("toolbar", { name: "bulkEdit.picked:0" });
        // Nothing to change until something is picked.
        expect(screen.queryByRole("button", { name: "bulkEdit.prices" })).toBeNull();
        await user.click(screen.getByRole("button", { name: "bulkEdit.pick:Caña" }));
        await user.click(screen.getByRole("button", { name: "bulkEdit.pick:Croquetas" }));
        expect(screen.getByRole("button", { name: "bulkEdit.pick:Caña" }).getAttribute("aria-pressed")).toBe("true");
        expect(bar.getAttribute("aria-label")).toBe("bulkEdit.picked:2");
        await user.click(screen.getByRole("button", { name: "bulkEdit.prices" }));
        expect(state.opened).toEqual({ dialog: "prices", ids: ["p1", SET_DISH] });
    });

    it("unpicks on a second tap and opens an edit with what is left; Done leaves select mode", async () => {
        const user = userEvent.setup();
        render(<HospitalityScreen manager />);
        await screen.findByTitle("Caña");
        await user.click(screen.getByRole("button", { name: "menu.moreActions" }));
        await user.click(await screen.findByRole("menuitem", { name: "bulkEdit.select" }));
        await user.click(await screen.findByRole("button", { name: "bulkEdit.pick:Caña" }));
        await user.click(screen.getByRole("button", { name: "bulkEdit.pick:Croquetas" }));
        await user.click(screen.getByRole("button", { name: "bulkEdit.pick:Caña" }));
        await user.click(screen.getByRole("button", { name: /bulkEdit\.soldOut/ }));
        expect(state.opened).toEqual({ dialog: "soldOut", ids: [SET_DISH] });
        await user.click(screen.getByRole("button", { name: "bulkEdit.done" }));
        expect(screen.queryByRole("toolbar")).toBeNull();
    });
});

// @vitest-environment jsdom
/**
 * The kitchen and the bar mark a dish sold out, and back in stock, from their
 * own screen (owner, 2026-12-07): what is out now is listed first with its
 * one-tap "Back in stock", the rest is found by name, the row flips at once
 * and flips back with the reason when the server refuses.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
    calls: [] as Array<{ productId: string; venueId: string | null; available: boolean }>,
    refuse: false,
    toasts: [] as Array<{ title: string; body?: string }>
}));

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined }));
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    useToast: () => ({ show: (toast: { title: string; body?: string }) => state.toasts.push(toast) })
}));

const product = (id: string, name: string, categoryId: string, available = true) => ({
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
    available,
    sold: 0
});

const menu = () => ({
    venues: [],
    venueId: "venue-a",
    categories: [
        { id: "tapas", name: "Tapas", color: "amber", station: "kitchen", icon: "utensils" as const },
        { id: "drinks", name: "Bebidas", color: "sky", station: "bar", icon: "beer" as const }
    ],
    products: [
        product("bravas", "Patatas bravas", "tapas"),
        product("pulpo", "Pulpo a la gallega", "tapas", false),
        product("cana", "Caña", "drinks"),
        ...Array.from({ length: 45 }, (_, i) => product(`extra-${i}`, `Montadito ${i}`, "tapas"))
    ]
});

vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({
    readMenuAction: async () => ({ ok: true, menu: menu() }),
    setAvailabilityAction: async (input: { productId: string; venueId: string | null; available: boolean }) => {
        state.calls.push(input);
        return state.refuse ? { ok: false, error: "Not now" } : { ok: true };
    }
}));

const { SoldOutButton, SOLD_OUT_PAGE } = await import("@polaris-app/hospitality/src/screens/sold-out-panel");

beforeEach(() => {
    state.calls = [];
    state.refuse = false;
    state.toasts = [];
});
afterEach(cleanup);

async function openPanel() {
    render(<SoldOutButton venueId="venue-a" />);
    // The count of what is out now is on the button before it is opened.
    await waitFor(() => expect(screen.getByRole("button", { name: /soldOut\.open/ }).textContent).toContain("1"));
    fireEvent.click(screen.getByRole("button", { name: /soldOut\.open/ }));
    return screen.findByRole("dialog");
}

const outNow = (dialog: HTMLElement) => within(dialog.querySelector("[aria-labelledby=sold-out-now]") as HTMLElement);
const toMark = (dialog: HTMLElement) => within(dialog.querySelector("[aria-labelledby=sold-out-mark]") as HTMLElement);

describe("sold out from the kitchen screen", () => {
    it("lists what is out now first, with its Back in stock", async () => {
        const dialog = await openPanel();
        expect(outNow(dialog).getByText("Pulpo a la gallega")).toBeTruthy();
        fireEvent.click(outNow(dialog).getByRole("button", { name: /soldOut\.back/ }));
        await waitFor(() => expect(state.calls).toEqual([{ productId: "pulpo", venueId: "venue-a", available: true }]));
        expect(outNow(dialog).queryByText("Pulpo a la gallega")).toBeNull();
        expect(outNow(dialog).getByText("soldOut.none")).toBeTruthy();
    });

    it("finds a dish by name and marks it sold out at once", async () => {
        const dialog = await openPanel();
        fireEvent.change(toMark(dialog).getByRole("textbox", { name: "soldOut.search" }), { target: { value: "cana" } });
        const row = dialog.querySelector("[data-sold-out-row=cana]") as HTMLElement;
        fireEvent.click(within(row).getByRole("button", { name: /soldOut\.mark/ }));
        // Optimistic: it is in the sold-out list before the server answers.
        expect(outNow(dialog).getByText("Caña")).toBeTruthy();
        await waitFor(() => expect(state.calls).toEqual([{ productId: "cana", venueId: "venue-a", available: false }]));
        await waitFor(() => expect(state.toasts.at(-1)?.title).toBe("soldOut.outDone:Caña"));
    });

    it("puts the row back with the reason when the server refuses", async () => {
        state.refuse = true;
        const dialog = await openPanel();
        const row = dialog.querySelector("[data-sold-out-row=bravas]") as HTMLElement;
        fireEvent.click(within(row).getByRole("button", { name: /soldOut\.mark/ }));
        await waitFor(() => expect(state.toasts.at(-1)).toEqual({ title: "errors.saveFailed", body: "Not now" }));
        expect(outNow(dialog).queryByText("Patatas bravas")).toBeNull();
        expect(dialog.querySelector("[data-sold-out-row=bravas]")).not.toBeNull();
    });

    it("draws a long menu a page at a time", async () => {
        const dialog = await openPanel();
        expect(toMark(dialog).getAllByRole("listitem")).toHaveLength(SOLD_OUT_PAGE);
        fireEvent.click(toMark(dialog).getByRole("button", { name: /soldOut\.more/ }));
        expect(toMark(dialog).getAllByRole("listitem")).toHaveLength(47);
    });
});

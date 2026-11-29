// @vitest-environment jsdom
/**
 * Prices and offers, rendered. A venue with no areas and no offers lands on an
 * empty state with its one action. An area's bulk change says how many prices
 * move before it saves and can be undone with the prices it replaced. An offer
 * saves only once it is valid. Charges save only what changed.
 */

import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const AREA = "0196f1d2-0000-7000-8000-0000000000a2";
const BEER = "0196f1d2-0000-7000-8000-0000000000b1";
const WINE = "0196f1d2-0000-7000-8000-0000000000b2";

const state = vi.hoisted(() => ({
    view: null as Record<string, unknown> | null,
    readPricing: vi.fn(),
    savePromotion: vi.fn(async (_input: unknown) => ({ ok: true, id: "x" })),
    setAreaPrices: vi.fn(async (_input: unknown) => ({ ok: true, before: [] as unknown[] })),
    saveCharges: vi.fn(async (_input: unknown) => ({ ok: true }))
}));

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({
    Field: ({ label, children }: { label: string; children: unknown }) => (
        <label>
            <span>{label}</span>
            {children as never}
        </label>
    ),
    useMoney: () => (cents: number) => (cents / 100).toFixed(2)
}));
vi.mock("@polaris-app/hospitality/src/actions/pricing", () => ({
    readPricingAction: state.readPricing,
    saveAreaAction: vi.fn(async () => ({ ok: true, id: AREA })),
    deleteAreaAction: vi.fn(async () => ({ ok: true })),
    setAreaPricesAction: state.setAreaPrices,
    savePromotionAction: state.savePromotion,
    deletePromotionAction: vi.fn(async () => ({ ok: true })),
    saveChargesAction: state.saveCharges
}));

const { PricingDialog } = await import("@polaris-app/hospitality/src/screens/pricing-panel");
const { ToastProvider } = await import("@polaris/ui");

const empty = { venueId: VENUE, areas: [], rooms: [], promotions: [], serviceBp: 0, promoStacking: "best", timeZone: "", dayEndsAt: 360, zoneInUse: "Europe/Madrid" };
const product = (id: string, name: string, price: number) => ({ id, name, price, categoryId: "c", available: true }) as never;

function open() {
    return render(
        <ToastProvider>
            <PricingDialog venueId={VENUE} currency="EUR" products={[product(BEER, "Caña", 250), product(WINE, "Copa de vino", 400)]} categories={[]} onClose={() => undefined} onSaved={() => undefined} />
        </ToastProvider>
    );
}

beforeEach(() => {
    state.view = empty;
    state.readPricing.mockImplementation(async () => ({ ok: true, pricing: state.view }));
    state.savePromotion.mockClear();
    state.setAreaPrices.mockClear();
    state.saveCharges.mockClear();
});
afterEach(cleanup);

describe("hospitality prices and offers", () => {
    it("a venue with no areas sees one price list and the action to add an area, at touch size", async () => {
        open();
        expect(await screen.findByText("areas.empty")).toBeTruthy();
        const add = screen.getByRole("button", { name: /areas.add/ });
        expect(add.className).toContain("min-h-11");
    });

    it("an empty offers tab offers to add one, and an offer saves only once it is valid", async () => {
        open();
        await screen.findByText("areas.empty");
        fireEvent.click(screen.getByRole("radio", { name: "pricing.promotions" }));
        expect(await screen.findByText("promotions.empty")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /promotions.add/ }));
        const save = screen.getByRole("button", { name: "actions.save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(save);
        expect(state.savePromotion).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText("promotions.name *"), { target: { value: "2x1 cañas" } });
        expect(save.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(save);
        await waitFor(() => expect(state.savePromotion).toHaveBeenCalledOnce());
        expect(state.savePromotion.mock.calls[0]?.[0]).toMatchObject({ venueId: VENUE, promotion: { name: "2x1 cañas", kind: "multibuy", buy: 2, pay: 1, active: true } });
    });

    it("previews a bulk change, saves only what moves, and undoes it with the prices it replaced", async () => {
        state.view = { ...empty, areas: [{ id: AREA, name: "Terraza", floorLabel: "", surchargeKind: "none", surchargeValue: 0, minimumSpend: 0, roomIds: [], prices: { [WINE]: 450 } }] };
        state.setAreaPrices.mockImplementationOnce(async () => ({ ok: true, before: [{ productId: BEER, price: null }, { productId: WINE, price: 450 }] }));
        open();
        fireEvent.click(await screen.findByRole("button", { name: /Terraza/ }));
        fireEvent.change(screen.getByLabelText("areas.bulk %"), { target: { value: "10" } });
        expect(screen.getByText("areas.preview:2")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "areas.apply" }));
        await waitFor(() => expect(state.setAreaPrices).toHaveBeenCalledOnce());
        expect(state.setAreaPrices.mock.calls[0]?.[0]).toEqual({ areaId: AREA, prices: [{ productId: BEER, price: 275 }, { productId: WINE, price: 495 }] });
        fireEvent.click(await screen.findByRole("button", { name: /areas.undo/ }));
        await waitFor(() => expect(state.setAreaPrices).toHaveBeenCalledTimes(2));
        expect(state.setAreaPrices.mock.calls[1]?.[0]).toEqual({ areaId: AREA, prices: [{ productId: BEER, price: null }, { productId: WINE, price: 450 }] });
    });

    it("charges save nothing until something changed", async () => {
        open();
        await screen.findByText("areas.empty");
        fireEvent.click(screen.getByRole("radio", { name: "pricing.charges" }));
        const save = await screen.findByRole("button", { name: "actions.save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        expect(screen.getByText("charges.zoneHint:Europe/Madrid")).toBeTruthy();
        fireEvent.change(screen.getByLabelText("charges.service %"), { target: { value: "10" } });
        expect(save.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(save);
        await waitFor(() => expect(state.saveCharges).toHaveBeenCalledWith({ venueId: VENUE, serviceBp: 1000, promoStacking: "best", timeZone: "", dayEndsAt: 360 }));
    });

    it("the business day's end is a time of day, 06:00 unless changed", async () => {
        open();
        await screen.findByText("areas.empty");
        fireEvent.click(screen.getByRole("radio", { name: "pricing.charges" }));
        const save = await screen.findByRole("button", { name: "actions.save" });
        const ends = screen.getByLabelText("charges.dayEnds") as HTMLInputElement;
        expect(ends.value).toBe("06:00");
        fireEvent.change(ends, { target: { value: "25:00" } });
        expect(ends.getAttribute("aria-invalid")).toBe("true");
        expect(save.getAttribute("aria-disabled")).toBe("true");
        fireEvent.change(ends, { target: { value: "4:30" } });
        expect(save.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(save);
        await waitFor(() => expect(state.saveCharges).toHaveBeenCalledWith({ venueId: VENUE, serviceBp: 0, promoStacking: "best", timeZone: "", dayEndsAt: 270 }));
    });
});

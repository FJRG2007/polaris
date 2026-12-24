// @vitest-environment jsdom
/**
 * The count sheet on a phone: each row says what the stock expects in the
 * item's own unit, a quantity typed in that unit is stored in base units
 * (1,5 kg is 1500 g), a row already counted shows its difference and its
 * cost, and Apply asks first, saying what will change.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const COUNT = "0196f1d2-0000-7000-8000-00000000cc01";

const state = vi.hoisted(() => ({
    setCounted: vi.fn(async () => ({ ok: true })),
    applyCount: vi.fn(async () => ({ ok: true, value: -75 })),
    readCount: vi.fn(),
    // One translator for every render, as the real hook keeps one per locale: a
    // new one each render reloads the sheet on every render (its loader depends
    // on it), and a reload landing between typing and leaving the box is what
    // made this test fail on a busy CI runner.
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key)
}));

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => state.t,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/stock", () => ({
    readCountsAction: vi.fn(async () => ({
        ok: true,
        view: {
            venue: { id: "v", name: "Bar Sol", currency: "EUR", pricesIncludeTax: true, autoSoldOut: false },
            categories: ["Almacén"],
            counts: [{ id: COUNT, category: "Almacén", status: "open", byName: "Ana", createdAt: "2029-01-25T10:00:00.000Z", appliedAt: null, lines: 2, counted: 1, value: -75 }]
        }
    })),
    readCountAction: state.readCount.mockImplementation(async () => ({
        ok: true,
        view: {
            count: { id: COUNT, venueId: "v", category: "Almacén", status: "open", byName: "Ana", createdAt: "2029-01-25T10:00:00.000Z", appliedAt: null, lines: 2, counted: 1, value: -75 },
            currency: "EUR",
            more: false,
            lines: [
                { itemId: "bun", name: "Bun", unit: "unit", sku: null, barcode: null, cost: 25, counted: 7, expected: 10, variance: -3, value: -75 },
                { itemId: "flour", name: "Flour", unit: "kg", sku: null, barcode: "8410", cost: 85, counted: null, expected: 12_500, variance: null, value: null }
            ]
        }
    })),
    setCountedAction: state.setCounted,
    applyCountAction: state.applyCount,
    cancelCountAction: vi.fn(async () => ({ ok: true })),
    startCountAction: vi.fn(async () => ({ ok: true, id: COUNT })),
    searchStockItemsAction: vi.fn(async () => ({ ok: true, items: [] }))
}));

const { CountsSection } = await import("@polaris-app/hospitality/src/screens/stock-counts");
const { ToastProvider } = await import("@polaris/ui");

afterEach(cleanup);

describe("hospitality count sheet", () => {
    it("shows what the stock expects, stores what is typed in base units, and asks before applying", async () => {
        render(<ToastProvider><CountsSection venueId={null} /></ToastProvider>);
        fireEvent.click(await screen.findByRole("button", { name: /Almacén/ }));
        const sheet = await screen.findByRole("region", { name: "stock.count.sheet" });
        // 12 500 g of flour reads as 12.5 kg.
        expect(await within(sheet).findByText(/stock\.count\.expected:stock\.amount:12\.5,stock\.unitShort\.kg/)).toBeTruthy();
        // The counted bun shows its difference and its cost.
        expect(within(sheet).getByText(/stock\.count\.variance:stock\.amount:-3,stock\.unitShort\.unit/)).toBeTruthy();
        const flour = within(sheet).getByRole("textbox", { name: "stock.count.countedOf:Flour" });
        // The sheet loaded once and is not reloading under the typing.
        expect(state.readCount).toHaveBeenCalledTimes(1);
        fireEvent.change(flour, { target: { value: "1,5" } });
        expect((flour as HTMLInputElement).value).toBe("1,5");
        fireEvent.blur(flour);
        expect(state.setCounted).toHaveBeenCalledWith({ id: COUNT, itemId: "flour", counted: 1500 });
        fireEvent.click(within(sheet).getByRole("button", { name: /stock\.count\.apply/ }));
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText(/stock\.count\.applyBody:1/)).toBeTruthy();
        fireEvent.click(within(dialog).getByRole("button", { name: "stock.count.apply" }));
        await vi.waitFor(() => expect(state.applyCount).toHaveBeenCalledWith({ id: COUNT }));
    });
});

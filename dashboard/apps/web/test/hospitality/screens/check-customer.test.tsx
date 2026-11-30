// @vitest-environment jsdom
/**
 * The customer on a check, rendered: a search that goes to the server and a
 * scanned code that adds the customer with Enter, a new customer saved with
 * marketing consent off unless it is switched on, the balance and a points
 * redemption never worth more than the check, and a reward taken back off.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000e1";
const ANA = "0196f1d2-0000-7000-8000-0000000000a1";

const program = { kind: "points", pointsPerEuro: 1, centsPer100: 500, minRedeem: 100, stampsForReward: 9, stampCategoryIds: [] };
const ana = { id: ANA, name: "Ana", phone: "600111222", email: "", note: "", allergies: "nuts", marketingConsent: false, consentAt: null, code: "ABCD2345", balance: 1000 };

const state = vi.hoisted(() => ({
    check: null as unknown,
    read: vi.fn(async (_input: unknown) => ({ ok: true, check: state.check })),
    search: vi.fn(async (_input: unknown) => ({ ok: true, customers: [] as unknown[] })),
    attach: vi.fn(async (_input: unknown) => ({ ok: true })),
    save: vi.fn(async (input: { id: string }) => ({ ok: true, customer: { id: input.id } })),
    redeem: vi.fn(async (_input: unknown) => ({ ok: true, value: 1000, units: 200 })),
    cancel: vi.fn(async (_input: unknown) => ({ ok: true }))
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(" ")}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => (cents: number) => `${(cents / 100).toFixed(2)} €` }));
vi.mock("@polaris-app/hospitality/src/actions/customers", () => ({
    readCheckCustomerAction: state.read,
    searchCustomersAction: state.search,
    attachCustomerAction: state.attach,
    saveCustomerAction: state.save,
    redeemAction: state.redeem,
    cancelRewardAction: state.cancel
}));

const { CheckCustomerDialog } = await import("@polaris-app/hospitality/src/screens/check-customer");
const { ToastProvider } = await import("@polaris/ui");

function order(extra: Record<string, unknown> = {}) {
    return {
        id: ORDER, tableId: null, label: "", status: "open", covers: 2, waiterName: "", waiterId: null, staffId: null, note: "", openedAt: "", discount: null, lines: [],
        totals: { subtotal: 1500, orderDiscount: 0, discounts: 0, promotions: 0, surcharges: 0, service: 0, total: 1500, taxes: [], taxIncluded: true },
        paid: 0, paidLineIds: [], version: 3, updatedByName: "", pickupNo: null, readyAt: null, rewardKind: "", ...extra
    } as never;
}

function open(extra: Record<string, unknown> = {}) {
    const onChanged = vi.fn();
    render(
        <ToastProvider>
            <CheckCustomerDialog order={order(extra)} venueId={VENUE} currency="EUR" onClose={() => undefined} onChanged={onChanged} />
        </ToastProvider>
    );
    return onChanged;
}

afterEach(() => {
    cleanup();
    for (const fn of [state.read, state.search, state.attach, state.save, state.redeem, state.cancel]) fn.mockClear();
});

describe("hospitality customer on a check", () => {
    it("searches on the server and adds a scanned card with Enter", async () => {
        state.check = { customer: null, program, available: 0, reward: null };
        state.search.mockResolvedValueOnce({ ok: true, customers: [ana] });
        const onChanged = open();
        const field = await screen.findByLabelText("customers.search");
        fireEvent.change(field, { target: { value: "ABCD2345" } });
        await screen.findByText("Ana");
        expect(state.search).toHaveBeenCalledWith({ venueId: VENUE, query: "ABCD2345", take: 20 });
        expect(screen.getByText(/loyalty.points 1000/)).toBeTruthy();
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(state.attach).toHaveBeenCalledWith({ orderId: ORDER, customerId: ANA }));
        expect(onChanged).toHaveBeenCalled();
    });

    it("saves a new customer with marketing consent off unless it is switched on", async () => {
        state.check = { customer: null, program, available: 0, reward: null };
        open();
        fireEvent.click(await screen.findByRole("button", { name: /customers.new/ }));
        fireEvent.change(screen.getByLabelText(/customers.name/), { target: { value: "Pepe" } });
        const consent = screen.getByRole("switch", { name: "customers.consent" });
        expect(consent.getAttribute("aria-checked")).toBe("false");
        fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
        await waitFor(() => expect(state.save).toHaveBeenCalledWith(expect.objectContaining({ venueId: VENUE, name: "Pepe", marketingConsent: false })));
        await waitFor(() => expect(state.attach).toHaveBeenCalled());
    });

    it("offers at most what the check is worth, and redeems it on this version of the check", async () => {
        state.check = { customer: ana, program, available: 1000, reward: null };
        open();
        expect(await screen.findByTestId("customer-balance")).toBeTruthy();
        expect(screen.getByText(/customers.allergiesSay nuts/)).toBeTruthy();
        // 15.00 of check at 5.00 per 100 points: 300 points at most, not the 1000 there are.
        const field = screen.getByLabelText("loyalty.pointsToUse") as HTMLInputElement;
        expect(field.value).toBe("300");
        fireEvent.change(field, { target: { value: "400" } });
        expect((screen.getByRole("button", { name: /loyalty.redeem/ }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(field, { target: { value: "200" } });
        fireEvent.click(screen.getByRole("button", { name: /loyalty.redeemFor 10.00 €/ }));
        await waitFor(() => expect(state.redeem).toHaveBeenCalledWith({ kind: "points", orderId: ORDER, points: 200, version: 3 }));
    });

    it("refuses points on a check that already has a discount, and takes a reward back off", async () => {
        state.check = { customer: ana, program, available: 1000, reward: null };
        open({ discount: { kind: "percent", value: 1000, reason: "staff" } });
        expect(await screen.findByText("loyalty.discountTaken")).toBeTruthy();
        cleanup();
        state.check = { customer: ana, program, available: 1000, reward: { kind: "points", units: 200, lineId: null } };
        open({ rewardKind: "points", discount: { kind: "amount", value: 1000, reason: "200 points" } });
        expect((await screen.findByRole("button", { name: /customers.remove/ }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: /loyalty.cancel/ }));
        await waitFor(() => expect(state.cancel).toHaveBeenCalledWith({ orderId: ORDER, version: 3 }));
    });
});

// @vitest-environment jsdom
/**
 * The pay screen (owner, 2026-12-07): the amount due large, the way to pay on
 * a tile each, the cash tendered with one-tap amounts and the change shown
 * large, and one Charge button. Driven as a waiter would: cash with change,
 * card, and a mixed payment sent as two payments in one charge.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000b2";
const pay = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ ok: true, closed: true, ticketNo: "T-1", printed: null })));

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(" ")}` : key);
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => t,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/till", () => ({ payAction: pay }));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ voidOrderAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/screens/display-push", () => ({
    useCustomerScreen: () => [null, () => undefined],
    CustomerScreenPicker: () => null
}));
const euros = (cents: number) => `${(cents / 100).toFixed(2)} EUR`;
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({
    useHospitalityFormat: () => ({ money: euros, rate: (bp: number) => `${bp / 100} %`, typed: (cents: number) => (cents / 100).toFixed(2) })
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => euros }));

const { PayDialog } = await import("@polaris-app/hospitality/src/screens/till-screen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(() => {
    cleanup();
    pay.mockClear();
});

const totals = { subtotal: 1_950, orderDiscount: 0, discounts: 0, promotions: 0, surcharges: 0, service: 0, total: 1_950, taxes: [], taxIncluded: true };
const line = { id: "0196f1d2-0000-7000-8000-0000000000c3", status: "sent", setOf: null, quantity: 1, name: "Paella", seat: 0, unitPrice: 1_950, modifiers: [], discount: null };

function open() {
    const onPaid = vi.fn();
    const order = { id: ORDER, version: 3, totals, paid: 0, lines: [line], paidLineIds: [] };
    const queue = { waiting: 0, submit: vi.fn() };
    render(
        <ToastProvider>
            <PayDialog order={order as never} currency="EUR" venueId={VENUE} cashRounding={0} country="ES" queue={queue as never} onClose={() => undefined} onPaid={onPaid} />
        </ToastProvider>
    );
    return onPaid;
}

const sent = () => (pay.mock.calls[0]![0] as { payments: Array<Record<string, unknown>> }).payments;

describe("the pay screen", () => {
    it("shows the amount due large and a tile for each way to pay", () => {
        open();
        expect(screen.getByTestId("pay-due").textContent).toBe("19.50 EUR");
        for (const method of ["cash", "card", "bizum", "mixed", "giftCard", "account"]) expect(document.querySelector(`[data-pay-method="${method}"]`), method).not.toBeNull();
        expect(document.querySelector('[data-pay-method="cash"]')?.getAttribute("aria-pressed")).toBe("true");
    });

    it("shows the change large and charges cash with what was tendered", async () => {
        const onPaid = open();
        await userEvent.type(screen.getByRole("textbox", { name: "pay.tendered" }), "50");
        expect(screen.getByTestId("pay-change").textContent).toBe("30.50 EUR");
        await userEvent.click(screen.getByRole("button", { name: /^pay\.charge/ }));
        expect(sent()).toEqual([expect.objectContaining({ method: "cash", amount: 1_950, tip: 0, tendered: 5_000, lineIds: [] })]);
        expect(onPaid).toHaveBeenCalledWith("T-1", null, expect.anything());
    });

    it("fills the tendered field from a quick amount", async () => {
        open();
        await userEvent.click(screen.getByRole("button", { name: "20.00 EUR" }));
        expect(screen.getByTestId("pay-change").textContent).toBe("0.50 EUR");
    });

    it("keeps Charge off while the cash tendered is short, and says how much", async () => {
        open();
        await userEvent.type(screen.getByRole("textbox", { name: "pay.tendered" }), "10");
        expect(screen.getByText(/pay\.short 9\.50 EUR/)).toBeTruthy();
        expect((screen.getByRole("button", { name: /^pay\.charge/ }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("charges a card with one tap on its tile and the Charge button", async () => {
        open();
        await userEvent.click(document.querySelector('[data-pay-method="card"]') as HTMLElement);
        expect(screen.queryByRole("textbox", { name: "pay.tendered" })).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: /^pay\.charge/ }));
        expect(sent()).toEqual([expect.objectContaining({ method: "card", amount: 1_950, tendered: 0 })]);
    });

    it("sends a mixed payment as its cash part and the rest together", async () => {
        open();
        await userEvent.click(document.querySelector('[data-pay-method="mixed"]') as HTMLElement);
        const charge = () => screen.getByRole("button", { name: /^pay\.charge/ }) as HTMLButtonElement;
        expect(charge().disabled).toBe(true);
        await userEvent.type(screen.getByRole("textbox", { name: "pay.cashPart" }), "10");
        await userEvent.click(charge());
        const payments = sent();
        expect(payments).toEqual([
            expect.objectContaining({ method: "cash", amount: 1_000, tendered: 1_000 }),
            expect.objectContaining({ method: "card", amount: 950, tendered: 0 })
        ]);
        // Two payments, two ids: a retry sends the same ones, never a third.
        expect(new Set(payments.map((p) => p.id)).size).toBe(2);
    });
});

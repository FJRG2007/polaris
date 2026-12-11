// @vitest-environment jsdom
/**
 * A check with nothing on it (a table opened by mistake, every line removed)
 * showed "Pay 0.00" and only the split-by-item hint, with no way to close it
 * (BUG-0226). The pay dialog now closes it as empty, which voids it; a check
 * whose lines were all given away still closes with nothing to pay.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000b2";
const voidOrder = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ ok: true })));

const t = (key: string) => key;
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
vi.mock("@polaris-app/hospitality/src/actions/till", () => ({ payAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ voidOrderAction: voidOrder }));
vi.mock("@polaris-app/hospitality/src/screens/display-push", () => ({
    useCustomerScreen: () => [null, () => undefined],
    CustomerScreenPicker: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({ useHospitalityFormat: () => ({ money: (cents: number) => `${(cents / 100).toFixed(2)} EUR`, rate: (bp: number) => `${bp / 100} %` }) }));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => (cents: number) => `${(cents / 100).toFixed(2)} EUR` }));

const { PayDialog } = await import("@polaris-app/hospitality/src/screens/till-screen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(() => {
    cleanup();
    voidOrder.mockClear();
});

const totals = { subtotal: 0, orderDiscount: 0, discounts: 0, promotions: 0, surcharges: 0, service: 0, total: 0, taxes: [], taxIncluded: true };
const line = { id: "0196f1d2-0000-7000-8000-0000000000c3", status: "sent", setOf: null };

function open(lines: readonly object[]) {
    const onClose = vi.fn();
    const order = { id: ORDER, version: 3, totals, paid: 0, lines, paidLineIds: [] };
    render(
        <ToastProvider>
            {/* The dialog reads only what it draws; the rest of an order is not needed here. */}
            <PayDialog order={order as never} currency="EUR" venueId={VENUE} cashRounding={0} country="ES" queue={{} as never} onClose={onClose} onPaid={() => undefined} />
        </ToastProvider>
    );
    return onClose;
}

describe("paying a check with nothing on it", () => {
    it("offers to close it as empty, voids it, and closes the dialog", async () => {
        const onClose = open([]);
        expect(screen.queryByText("pay.pickItems")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "pay.closeEmpty" }));
        expect(voidOrder).toHaveBeenCalledWith({ orderId: ORDER, version: 3 });
        expect(onClose).toHaveBeenCalled();
    });

    it("still closes a check whose lines were given away with nothing to pay", () => {
        open([line]);
        expect(screen.getByRole("button", { name: "pay.closeFree" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "pay.closeEmpty" })).toBeNull();
    });
});

// @vitest-environment jsdom
/**
 * The offers on a check, rendered: a code field only when the venue has code
 * offers, a PIN only for an added offer limited to some roles, and the code
 * sent upper-cased with the chosen offers.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const STAFF = "0196f1d2-0000-7000-8000-0000000000d1";
const LOCALS = "0196f1d2-0000-7000-8000-0000000000d2";

const state = vi.hoisted(() => ({ save: vi.fn(async (_input: unknown) => ({ ok: true })) }));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string) => key,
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
    )
}));
vi.mock("@polaris-app/hospitality/src/actions/pricing", () => ({ setOrderPromotionsAction: state.save }));
vi.mock("@polaris-app/hospitality/src/actions/gift-cards", () => ({ setVoucherAction: vi.fn(async () => ({ ok: true, off: 0, currency: "EUR" })) }));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({ useHospitalityFormat: () => ({ money: (cents: number) => String(cents) }) }));

const { OffersDialog } = await import("@polaris-app/hospitality/src/screens/offers-dialog");
const { ToastProvider } = await import("@polaris/ui");

const offers = [
    { id: STAFF, name: "Staff meal", roles: ["manager"] },
    { id: LOCALS, name: "Locals", roles: [] }
];

function open(props: { codes: boolean; manager?: boolean }) {
    const onSaved = vi.fn();
    render(
        <ToastProvider>
            <OffersDialog orderId={ORDER} offers={offers} codes={props.codes} code="" promoIds={[]} manager={props.manager ?? false} onClose={() => undefined} onSaved={onSaved} />
        </ToastProvider>
    );
    return onSaved;
}

afterEach(() => {
    cleanup();
    state.save.mockClear();
});

describe("hospitality offers on a check", () => {
    it("asks no code when the venue has no code offers, and no PIN for an open offer", async () => {
        const onSaved = open({ codes: false });
        expect(screen.queryByLabelText("promotions.code")).toBeNull();
        const save = screen.getByRole("button", { name: "actions.save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(screen.getByRole("button", { name: "Locals" }));
        expect(screen.queryByText("approval.pin *")).toBeNull();
        fireEvent.click(save);
        await waitFor(() => expect(state.save).toHaveBeenCalledWith({ orderId: ORDER, code: "", promoIds: [LOCALS], pin: undefined }));
        expect(onSaved).toHaveBeenCalled();
    });

    it("asks a PIN for an offer limited to managers, and sends it with the code upper-cased", async () => {
        open({ codes: true });
        fireEvent.change(screen.getByLabelText("promotions.code"), { target: { value: "verano" } });
        fireEvent.click(screen.getByRole("button", { name: "Staff meal" }));
        const save = screen.getByRole("button", { name: "actions.save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        fireEvent.change(screen.getByLabelText(/approval.pin/), { target: { value: "4821" } });
        fireEvent.click(save);
        await waitFor(() => expect(state.save).toHaveBeenCalledWith({ orderId: ORDER, code: "VERANO", promoIds: [STAFF], pin: "4821" }));
    });

    it("never asks a manager for a PIN", () => {
        open({ codes: false, manager: true });
        fireEvent.click(screen.getByRole("button", { name: "Staff meal" }));
        expect(screen.queryByText("approval.pin *")).toBeNull();
    });
});

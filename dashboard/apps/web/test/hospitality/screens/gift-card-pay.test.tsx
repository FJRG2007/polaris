// @vitest-environment jsdom
/**
 * Paying with a gift card at the till: a scanned code (typed, then Enter) is
 * read for this check, the card's balance shows, and the button pays what it
 * covers of the bill, saying what is left to pay another way; a card that
 * cannot pay says why and offers no button.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-0000000000v1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000o1";

const state = vi.hoisted(() => ({ answer: null as unknown, lookUp: vi.fn() }));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error);
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/gift-cards", () => ({ lookUpCardAction: state.lookUp }));

const { GiftCardPay } = await import("@polaris-app/hospitality/src/screens/gift-card-pay");

const card = { id: "c", kind: "giftCard", last4: "QRST", balance: 3000, available: 3000, expiresOn: "2027-12-31", status: "live" };
const money = (cents: number) => `${(cents / 100).toFixed(2)} EUR`;

function open(due: number) {
    const onPay = vi.fn();
    render(<GiftCardPay venueId={VENUE} orderId={ORDER} due={due} money={money} disabled={false} onPay={onPay} onBack={() => undefined} />);
    const input = screen.getByLabelText("gift.code");
    fireEvent.change(input, { target: { value: "abcd-efgh" } });
    fireEvent.submit(input.closest("form")!);
    return onPay;
}

describe("paying with a gift card", () => {
    afterEach(() => { cleanup(); state.lookUp.mockReset(); });

    it("reads the card for this check and pays what it covers, naming the rest", async () => {
        state.lookUp.mockResolvedValue({ ok: true, card, refusal: null });
        const onPay = open(4500);
        expect(state.lookUp).toHaveBeenCalledWith({ venueId: VENUE, code: "ABCD-EFGH", orderId: ORDER, amount: 4500 });
        const pay = await screen.findByRole("button", { name: /gift.payWith/ });
        expect(pay.textContent).toContain("30.00 EUR");
        expect(screen.getByText(/gift.restOther/).textContent).toContain("15.00 EUR");
        fireEvent.click(pay);
        expect(onPay).toHaveBeenCalledWith("ABCD-EFGH", 3000);
    });

    it("pays only the bill when the card holds more", async () => {
        state.lookUp.mockResolvedValue({ ok: true, card, refusal: null });
        const onPay = open(1200);
        fireEvent.click(await screen.findByRole("button", { name: /gift.payWith/ }));
        expect(onPay).toHaveBeenCalledWith("ABCD-EFGH", 1200);
        expect(screen.queryByText(/gift.restOther/)).toBeNull();
    });

    it("says why a card cannot pay, and offers nothing to press", async () => {
        state.lookUp.mockResolvedValue({ ok: true, card: { ...card, status: "expired" }, refusal: "expired" });
        open(1200);
        await screen.findByText("gift.refusals.expired");
        expect(screen.queryByRole("button", { name: /gift.payWith/ })).toBeNull();
    });

    it("shows the server's refusal of a code it cannot read", async () => {
        state.lookUp.mockResolvedValue({ ok: false, error: "That code is not valid." });
        open(1200);
        await waitFor(() => expect(screen.getByText("That code is not valid.")).toBeTruthy());
    });
});

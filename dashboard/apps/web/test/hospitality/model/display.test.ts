import { describe, expect, it } from "vitest";
import { THANKS_MS, displayState, displayView, readScreen } from "@polaris-app/hospitality/src/model/display";
import { DEFAULT_CUSTOMER_SCREEN, readCustomerScreen } from "@polaris-app/hospitality/src/model/customer-screen";

const line = (over: object = {}) => ({ id: "l1", name: "Coffee", quantity: 2, unitPrice: 150, taxRateBp: 1000, modifiers: [], discount: null, note: "", course: 0, station: "bar", status: "sent", ...over });
const order = (over: object = {}) => ({
    ticketNo: null, place: "T1", covers: 2, waiterName: "", note: "", discount: null, taxIncluded: true,
    lines: [line(), line({ id: "l2", status: "void" })], payments: [] as { method: string; amount: number; rounding: number; tip: number; tendered: number | null }[],
    status: "open", closedAt: null as Date | null, ...over
});

describe("customer display", () => {
    it("reads the screen kept on the till", () => {
        expect(readScreen(null)).toBe(1);
        expect(readScreen("off")).toBeNull();
        expect(readScreen("3")).toBe(3);
        expect(readScreen("9")).toBe(1);
    });

    it("shows a paid check only for its thank-you", () => {
        const now = Date.now();
        expect(displayState(null, now)).toBe("idle");
        expect(displayState({ status: "billed", closedAt: null }, now)).toBe("paying");
        expect(displayState({ status: "paid", closedAt: new Date(now - 1000) }, now)).toBe("paid");
        expect(displayState({ status: "paid", closedAt: new Date(now - THANKS_MS) }, now)).toBe("idle");
    });

    it("charges the asked amount over the live lines, or the rest when none was asked", () => {
        const view = displayView({ venueName: "Bar", currency: "EUR", order: order({ payments: [{ method: "card", amount: 100, rounding: 0, tip: 0, tendered: null }] }), amount: null, link: null });
        expect(view).toMatchObject({ state: "paying", total: 300, paid: 100, amount: 200, lines: [{ quantity: 2, name: "Coffee", total: 300 }] });
        expect(displayView({ venueName: "Bar", currency: "EUR", order: order(), amount: 120, link: null })).toMatchObject({ amount: 120 });
    });

    it("thanks with the tip and the change once paid", () => {
        const now = Date.now();
        const paid = order({ status: "paid", closedAt: new Date(now), payments: [{ method: "cash", amount: 300, rounding: 0, tip: 50, tendered: 500 }] });
        expect(displayView({ venueName: "Bar", currency: "EUR", order: paid, amount: 350, link: "https://x/r", now })).toMatchObject({ state: "paid", total: 350, change: 150, link: "https://x/r" });
        expect(displayView({ venueName: "Bar", currency: "EUR", order: null, amount: null, link: null })).toEqual({ state: "idle", venueName: "Bar" });
    });

    it("greets with the venue's logo and footer when idle, and leaves out the blank ones", () => {
        expect(displayView({ venueName: "Bar", currency: "EUR", order: null, amount: null, link: null, logo: " /api/hospitality/images/x.webp ", footer: " Thanks " }))
            .toEqual({ state: "idle", venueName: "Bar", logo: "/api/hospitality/images/x.webp", footer: "Thanks" });
        expect(displayView({ venueName: "Bar", currency: "EUR", order: null, amount: null, link: null, logo: "  ", footer: "" })).toEqual({ state: "idle", venueName: "Bar" });
    });

    it("reads a venue's customer screen total: unset or unreadable is on with everything", () => {
        expect(readCustomerScreen(null)).toEqual(DEFAULT_CUSTOMER_SCREEN);
        expect(readCustomerScreen([1])).toEqual(DEFAULT_CUSTOMER_SCREEN);
        expect(readCustomerScreen({ enabled: "no" })).toEqual(DEFAULT_CUSTOMER_SCREEN);
        expect(readCustomerScreen({ enabled: false })).toEqual({ ...DEFAULT_CUSTOMER_SCREEN, enabled: false });
    });

    it("leaves out what the venue switched off", () => {
        const now = Date.now();
        const show = (over: object) => ({ ...DEFAULT_CUSTOMER_SCREEN, ...over });
        const base = { venueName: "Bar", currency: "EUR", amount: null, logo: "/l.webp", footer: "Hi" };
        expect(displayView({ ...base, order: order(), link: null, show: show({ enabled: false }) })).toMatchObject({ state: "idle" });
        expect(displayView({ ...base, order: order(), link: null, show: show({ paying: false }) })).toMatchObject({ state: "idle", logo: "/l.webp" });
        const paid = order({ status: "paid", closedAt: new Date(now), payments: [{ method: "cash", amount: 300, rounding: 0, tip: 0, tendered: 300 }] });
        expect(displayView({ ...base, order: paid, link: "https://x/r", now, show: show({ thanks: false }) })).toMatchObject({ state: "idle" });
        expect(displayView({ ...base, order: paid, link: "https://x/r", now, show: show({ receiptQr: false }) })).toMatchObject({ state: "paid", link: null });
        expect(displayView({ ...base, order: null, link: null, show: show({ idle: false }) })).toEqual({ state: "idle", venueName: "Bar" });
    });
});

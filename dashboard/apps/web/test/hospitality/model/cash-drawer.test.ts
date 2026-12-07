/**
 * The cash drawer settings: where the drawer is and what each way to pay does
 * on paying. The default is what every venue did before the setting existed
 * (the till printer's drawer, opened by money that stays in it, a receipt
 * every time), a drawer Polaris does not drive is never pulsed, and the
 * receipt carries the pulse only when it prints on the drawer's own printer.
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_DRAWER, cashDrawerInput, kickWithReceipt, paymentPlan, readCashDrawer, ruleOf } from "@polaris-app/hospitality/src/model/cash-drawer";

const PRINTER = "0196f1d2-0000-7000-8000-0000000000a1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000a2";
const cashOnly = (m: string) => m === "cash";

describe("hospitality cash drawer settings", () => {
    it("reads anything unreadable as the default, and a standalone drawer with no device as the till printer's", () => {
        expect(readCashDrawer(null)).toEqual(DEFAULT_DRAWER);
        expect(readCashDrawer({ mode: "teleport" })).toEqual(DEFAULT_DRAWER);
        expect(readCashDrawer({ mode: "standalone", printerId: null }).mode).toBe("printer");
        expect(cashDrawerInput.safeParse({ mode: "standalone", printerId: null }).success).toBe(false);
        expect(cashDrawerInput.safeParse({ mode: "standalone", printerId: PRINTER }).success).toBe(true);
    });

    it("by default opens for cash, not for card, and prints every receipt", () => {
        expect(ruleOf(DEFAULT_DRAWER, "cash", cashOnly)).toEqual({ drawer: true, receipt: "always", invoice: false });
        expect(ruleOf(DEFAULT_DRAWER, "card", cashOnly)).toEqual({ drawer: false, receipt: "always", invoice: false });
        expect(paymentPlan(DEFAULT_DRAWER, ["card"], false, cashOnly)).toMatchObject({ kick: false, receipt: "always" });
        expect(paymentPlan(DEFAULT_DRAWER, ["cash"], false, cashOnly)).toMatchObject({ kick: true, receipt: "always", printerId: null });
    });

    it("opens for change handed back even on a method that does not open it", () => {
        expect(paymentPlan(DEFAULT_DRAWER, ["tender:x"], true, cashOnly).kick).toBe(true);
    });

    it("never pulses a drawer opened by hand or run by another program, and says when to open it by hand", () => {
        const manual = paymentPlan({ ...DEFAULT_DRAWER, mode: "manual" }, ["cash"], true, cashOnly);
        expect(manual).toMatchObject({ kick: false, byHand: true });
        const external = paymentPlan({ ...DEFAULT_DRAWER, mode: "external" }, ["cash"], true, cashOnly);
        expect(external).toMatchObject({ kick: false, byHand: false });
    });

    it("mixes methods: the drawer opens if any opens it, the most asking receipt wins, an invoice if any offers one", () => {
        const drawer = { ...DEFAULT_DRAWER, methods: { cash: { drawer: true, receipt: "ask" as const, invoice: false }, card: { drawer: false, receipt: "never" as const, invoice: true } } };
        expect(paymentPlan(drawer, ["card"], false, cashOnly)).toMatchObject({ kick: false, receipt: "never", invoice: true });
        expect(paymentPlan(drawer, ["card", "cash"], false, cashOnly)).toMatchObject({ kick: true, receipt: "ask", invoice: true });
        expect(paymentPlan({ ...drawer, methods: { ...drawer.methods, card: { drawer: false, receipt: "always", invoice: false } } }, ["card", "cash"], false, cashOnly).receipt).toBe("always");
    });

    it("a check closed with nothing to pay opens nothing", () => {
        expect(paymentPlan(DEFAULT_DRAWER, [], false, cashOnly).kick).toBe(false);
    });

    it("lets the receipt carry the pulse only on the drawer's own printer when it prints on paying", () => {
        const plan = paymentPlan(DEFAULT_DRAWER, ["cash"], false, cashOnly);
        expect(kickWithReceipt(plan, PRINTER)).toBe(true);
        expect(kickWithReceipt(plan, null)).toBe(false);
        expect(kickWithReceipt(paymentPlan({ ...DEFAULT_DRAWER, printerId: OTHER }, ["cash"], false, cashOnly), PRINTER)).toBe(false);
        expect(kickWithReceipt(paymentPlan({ ...DEFAULT_DRAWER, printerId: PRINTER }, ["cash"], false, cashOnly), PRINTER)).toBe(true);
        const ask = paymentPlan({ ...DEFAULT_DRAWER, methods: { cash: { drawer: true, receipt: "ask", invoice: false } } }, ["cash"], false, cashOnly);
        expect(kickWithReceipt(ask, PRINTER)).toBe(false);
    });
});

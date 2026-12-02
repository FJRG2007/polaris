/**
 * A check with nothing left to pay (an invitation, a 100% discount) closes
 * with a payment of 0: the pay input takes it only as a plain closing, never
 * with a tip, change, items or a tab.
 */

import { describe, expect, it } from "vitest";
import { payInput } from "@polaris-app/hospitality/src/model/till-schemas";

const ID = "4f8b2a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const ORDER = "5a9c3b4f-2d3e-4f60-9bac-1d2e3f4a5b6c";
const zero = (over: Record<string, unknown> = {}) => payInput.safeParse({ orderId: ORDER, payments: [{ id: ID, method: "cash", amount: 0, ...over }] }).success;

describe("closing a check with nothing to pay", () => {
    it("takes a payment of 0 on its own", () => {
        expect(zero()).toBe(true);
        expect(zero({ method: "card" })).toBe(true);
    });

    it("refuses a payment of 0 that carries a tip, change, items or a tab", () => {
        expect(zero({ tip: 100 })).toBe(false);
        expect(zero({ tendered: 500 })).toBe(false);
        expect(zero({ lineIds: [ORDER] })).toBe(false);
        expect(zero({ method: "account", accountId: ORDER })).toBe(false);
    });

    it("still refuses a negative amount", () => {
        expect(zero({ amount: -1 })).toBe(false);
    });
});

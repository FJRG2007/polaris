/** A payment waiting on the device counts as paid, so it is never taken twice. */

import { describe, expect, it } from "vitest";

const { queuedPayments } = await import("@polaris-app/hospitality/src/model/offline-queue");

const op = (orderId: string, ...payments: object[]) => ({ id: `pay:${orderId}`, kind: "pay", queuedAt: 1, payload: { orderId, payments } });
const check = { total: 5000, paid: 1000, stored: new Set<string>(), cashRounding: 0 };

describe("hospitality queued payments", () => {
    it("counts what waits for this check, with the items it pays", () => {
        const ops = [op("o", { id: "p", method: "card", amount: 2000, lineIds: ["a"] }), op("other", { id: "q", method: "card", amount: 999 })];
        expect(queuedPayments(ops, "o", check)).toEqual({ covered: 2000, lineIds: ["a"] });
    });

    it("counts a payment the server already shows only once", () => {
        const ops = [op("o", { id: "p", method: "card", amount: 2000 })];
        expect(queuedPayments(ops, "o", { ...check, stored: new Set(["p"]) }).covered).toBe(0);
    });

    it("counts the rounding of cash that settles the rest", () => {
        const ops = [op("o", { id: "p", method: "cash", amount: 4000 })];
        expect(queuedPayments(ops, "o", { ...check, total: 5002, cashRounding: 5 }).covered).toBe(4002);
    });
});

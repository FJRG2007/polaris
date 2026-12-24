/**
 * The voids and adjustments log read from the append-only audit trail: one
 * row per removal of a sent item, check voided with sent items, paid check
 * reopened, refund, comp, discount and walk-out, with the amount worked out by
 * the one pricing function - and an older event with no amount shows as "not
 * recorded", never as 0. Unsent removals are not voids.
 */

import { describe, expect, it } from "vitest";
import { lineTotal } from "@polaris-app/hospitality/src/model/pricing";
import { voidEntry, voidTotals, voidsByPerson, type AuditRow } from "@polaris-app/hospitality/src/model/void-log";

const at = new Date("2026-12-07T21:30:00Z");
const row = (kind: string, payload: unknown, actorName = "Ana"): AuditRow => ({ id: `${kind}-${actorName}-${JSON.stringify(payload).length}`, kind, orderId: "o1", actorName, at, payload });
const line = { name: "Beer", quantity: 2, unitPrice: 250, taxRateBp: 1000, status: "sent", modifiers: [{ name: "Lemon", price: 30 }], discount: null, promoOff: null, surcharge: 20 };

describe("hospitality voids log", () => {
    it("prices a removed sent item with the pricing function, modifiers and surcharge included", () => {
        const entry = voidEntry(row("line.remove", { reason: "Wrong table", approvedBy: { name: "Marta" }, line }));
        expect(entry).toMatchObject({ kind: "lineVoid", what: "2 x Beer", reason: "Wrong table", approvedBy: "Marta", by: "Ana" });
        expect(entry?.amount).toBe(lineTotal({ unitPrice: 250, quantity: 2, taxRateBp: 1000, modifiers: [{ name: "Lemon", price: 30 }], surcharge: 20 }));
        expect(entry?.amount).toBe(580);
    });

    it("skips an item taken off before it was sent, and a check closed with nothing sent", () => {
        expect(voidEntry(row("line.remove", { reason: "", line: { ...line, status: "pending" } }))).toBeNull();
        expect(voidEntry(row("order.void", { reason: "", fired: 0 }))).toBeNull();
    });

    it("reads a voided check's total, and an older one without it as not recorded", () => {
        expect(voidEntry(row("order.void", { reason: "Left", fired: 2, total: 1800 }))?.amount).toBe(1800);
        expect(voidEntry(row("order.void", { reason: "Left", fired: 2 }))?.amount).toBeNull();
    });

    it("tells comps from discounts as the sales report does, and keeps older discounts without an amount", () => {
        expect(voidEntry(row("order.discount", { discount: { kind: "percent", value: 10_000, reason: "Regular" }, off: 900, gross: 900 }))).toMatchObject({ kind: "comp", amount: 900 });
        expect(voidEntry(row("order.discount", { discount: { kind: "amount", value: 900, reason: "Birthday" }, off: 900, gross: 900 }))?.kind).toBe("comp");
        expect(voidEntry(row("order.discount", { discount: { kind: "percent", value: 1000, reason: "Staff" }, off: 90, gross: 900 }))).toMatchObject({ kind: "discount", amount: 90 });
        expect(voidEntry(row("order.discount", { discount: { kind: "percent", value: 10_000, reason: "Old" } }))).toMatchObject({ kind: "comp", amount: null });
        expect(voidEntry(row("order.discount", { discount: null }))).toBeNull();
    });

    it("reads refunds, reopened paid checks and walk-outs with their ticket and amount", () => {
        expect(voidEntry(row("order.refund", { reason: "Cold", amount: 450, ticketNo: "T-9" }))).toMatchObject({ kind: "refund", amount: 450, ticketNo: "T-9" });
        expect(voidEntry(row("order.reopen", { reason: "Wrong item", ticketNo: "T-7", refunded: [{ method: "cash", amount: 1200, tip: 0 }, { method: "card", amount: 300, tip: 50 }] }))).toMatchObject({ kind: "reopen", amount: 1500 });
        expect(voidEntry(row("order.walkout", { reason: "Ran", lost: 2300, approvedBy: { name: "Marta" } }))).toMatchObject({ kind: "walkout", amount: 2300 });
    });

    it("never throws on a damaged payload or an unrelated kind", () => {
        expect(voidEntry(row("line.remove", "nonsense"))).toBeNull();
        expect(voidEntry(row("order.refund", { amount: 1.5 }))).toBeNull();
        expect(voidEntry(row("payment.add", { amount: 100 }))).toBeNull();
    });

    it("sums per kind exactly, counting rows with no amount apart, and per person most money first", () => {
        const entries = [
            voidEntry(row("order.refund", { reason: "", amount: 450 }, "Ana")),
            voidEntry(row("order.refund", { reason: "x", amount: 155 }, "Luis")),
            voidEntry(row("order.void", { reason: "", fired: 1 }, "Luis")),
            voidEntry(row("order.void", { reason: "y", fired: 1, total: 1000 }, "Luis"))
        ].filter((e) => e !== null);
        expect(voidTotals(entries)).toEqual([
            { kind: "checkVoid", count: 2, amount: 1000, unknown: 1 },
            { kind: "refund", count: 2, amount: 605, unknown: 0 }
        ]);
        expect(voidsByPerson(entries)).toEqual([
            { by: "Luis", count: 3, amount: 1155 },
            { by: "Ana", count: 1, amount: 450 }
        ]);
    });
});

/**
 * The exceptions report and the loss prevention settings. Each person's
 * voids, discounts, refunds, no-sales and transfers are counted on their own
 * checks; what reached the kitchen is set against what was charged; a person
 * is flagged only well above the venue's own rate and past a minimum; a
 * drawer off by more than the tolerance is flagged. Settings read total, with
 * strict defaults.
 */

import { describe, expect, it } from "vitest";
import { baselineOf, classify, exceptionsReport, type CheckFact, type ExceptionEvent } from "@polaris-app/hospitality/src/model/exceptions";
import { LOSS_PREVENTION_DEFAULTS, lossPreventionSchema, noSaleInput, readLossPrevention } from "@polaris-app/hospitality/src/model/loss-prevention";

const settings = { outlierFactor: 2, outlierMinimum: 3, varianceTolerance: 200 };
const sentLine = { status: "sent", unitPrice: 450, quantity: 2, modifiers: [{ name: "XL", price: 50 }] };
const voidAfterSend = (orderId: string, actorName = "Ana"): ExceptionEvent => ({ kind: "line.remove", actorName, orderId, payload: { reason: "dropped", line: sentLine } });
const checks = (waiter: string, n: number, served = 1000, charged = 1000): CheckFact[] => Array.from({ length: n }, (_, i) => ({ id: `${waiter}-${i}`, waiter, served, charged }));

describe("hospitality exceptions: what counts", () => {
    it("a sent line taken off is a void after send, at its price with modifiers", () => {
        expect(classify(voidAfterSend("o"))).toEqual({ kind: "voidAfterSend", amount: 1000 });
    });

    it("a pending line taken off is a removal before send", () => {
        expect(classify({ kind: "line.remove", actorName: "Ana", orderId: "o", payload: { line: { ...sentLine, status: "pending" } } })?.kind).toBe("removedBeforeSend");
    });

    it("a check voided with nothing sent is not an exception; one the kitchen had is", () => {
        expect(classify({ kind: "order.void", actorName: "Ana", orderId: "o", payload: { fired: 0 } })).toBeNull();
        expect(classify({ kind: "order.void", actorName: "Ana", orderId: "o", payload: { fired: 2 } })?.kind).toBe("voidedCheck");
    });

    it("refunds, reopens, walk-outs and unconfirmed offline steps carry their money", () => {
        expect(classify({ kind: "order.refund", actorName: "Ana", orderId: "o", payload: { amount: 700 } })).toEqual({ kind: "refund", amount: 700 });
        expect(classify({ kind: "order.reopen", actorName: "Ana", orderId: "o", payload: { refunded: [{ amount: 300 }, { amount: 200 }] } })).toEqual({ kind: "reopen", amount: 500 });
        expect(classify({ kind: "order.walkout", actorName: "Ana", orderId: "o", payload: { lost: 2500 } })).toEqual({ kind: "walkout", amount: 2500 });
        expect(classify({ kind: "approval.unconfirmed", actorName: "Ana", orderId: "o", payload: { amount: 900 } })).toEqual({ kind: "unconfirmed", amount: 900 });
    });

    it("no-sales, handovers and merges count; a plain table move and a removed discount do not", () => {
        expect(classify({ kind: "drawer.nosale", actorName: "Bar", orderId: null, payload: {} })?.kind).toBe("noSale");
        expect(classify({ kind: "order.handover", actorName: "Ana", orderId: "o", payload: {} })?.kind).toBe("transfer");
        expect(classify({ kind: "order.move", actorName: "Ana", orderId: "o", payload: { mergedInto: "p" } })?.kind).toBe("transfer");
        expect(classify({ kind: "order.move", actorName: "Ana", orderId: "o", payload: { tableId: "t", mergedInto: null } })).toBeNull();
        expect(classify({ kind: "order.discount", actorName: "Ana", orderId: "o", payload: { discount: null } })).toBeNull();
    });

    it("unreadable payloads count as nothing rather than throwing", () => {
        expect(classify({ kind: "order.refund", actorName: "Ana", orderId: "o", payload: "junk" })).toEqual({ kind: "refund", amount: 0 });
        expect(classify({ kind: "something.else", actorName: "Ana", orderId: "o", payload: {} })).toBeNull();
    });
});

describe("hospitality exceptions: who stands out", () => {
    it("a check's exceptions belong to its waiter, even when a manager's device did them", () => {
        const report = exceptionsReport({ events: [voidAfterSend("Ana-0", "Bar tablet")], checks: checks("Ana", 1), shifts: [], settings });
        expect(report.people.map((p) => [p.name, p.counts.voidAfterSend])).toEqual([["Ana", 1]]);
    });

    it("flags a waiter whose voids after send are far above the venue's, past the minimum", () => {
        const events = [voidAfterSend("Ana-0"), voidAfterSend("Ana-1"), voidAfterSend("Ana-2"), voidAfterSend("Ana-3"), voidAfterSend("Luis-0")];
        const report = exceptionsReport({ events, checks: [...checks("Ana", 10), ...checks("Luis", 30)], shifts: [], settings });
        const ana = report.people.find((p) => p.name === "Ana")!;
        const luis = report.people.find((p) => p.name === "Luis")!;
        expect(ana.flags).toContain("voidAfterSend");
        expect(luis.flags).toEqual([]);
        expect(report.flagged).toBe(1);
        expect(report.people[0]!.name).toBe("Ana");
    });

    it("never flags below the minimum, however high the rate", () => {
        const report = exceptionsReport({ events: [voidAfterSend("Ana-0"), voidAfterSend("Ana-1")], checks: [...checks("Ana", 2), ...checks("Luis", 50)], shifts: [], settings });
        expect(report.people.find((p) => p.name === "Ana")!.flags).toEqual([]);
    });

    it("a team that all voids alike is nobody's outlier", () => {
        const events = ["Ana", "Luis", "Eva"].flatMap((w) => [0, 1, 2].map((i) => voidAfterSend(`${w}-${i}`)));
        const report = exceptionsReport({ events, checks: ["Ana", "Luis", "Eva"].flatMap((w) => checks(w, 10)), shifts: [], settings });
        expect(report.flagged).toBe(0);
    });

    it("measures against the venue's longer baseline when given one", () => {
        const events = [0, 1, 2].map((i) => voidAfterSend(`Ana-${i}`));
        const quietMonth = baselineOf([voidAfterSend("x")], checks("x", 100));
        const report = exceptionsReport({ events, checks: checks("Ana", 10), shifts: [], settings, baseline: quietMonth });
        expect(report.people[0]!.flags).toContain("voidAfterSend");
    });

    it("sets what reached the kitchen against what was charged, and flags an unusual gap", () => {
        const report = exceptionsReport({ events: [], checks: [...checks("Ana", 5, 1000, 400), ...checks("Luis", 20, 1000, 1000)], shifts: [], settings });
        const ana = report.people.find((p) => p.name === "Ana")!;
        expect([ana.served, ana.charged, ana.gap]).toEqual([5000, 2000, 3000]);
        expect(ana.flags).toContain("gap");
        expect(report.people.find((p) => p.name === "Luis")!.gap).toBe(0);
    });

    it("flags a drawer count off by more than the tolerance, either way, on whoever closed it", () => {
        const report = exceptionsReport({ events: [], checks: [], shifts: [{ closedBy: "Lola", counted: 9_500, expected: 10_000 }, { closedBy: "Pepe", counted: 10_100, expected: 10_000 }], settings });
        expect(report.people.find((p) => p.name === "Lola")).toMatchObject({ variance: -500, flags: ["variance"] });
        expect(report.people.find((p) => p.name === "Pepe")).toMatchObject({ variance: 100, flags: [] });
    });
});

describe("hospitality loss prevention settings", () => {
    it("a venue that never saved them gets the strict defaults", () => {
        expect(readLossPrevention(null)).toEqual(LOSS_PREVENTION_DEFAULTS);
        expect(LOSS_PREVENTION_DEFAULTS).toMatchObject({ secondPerson: true, noSaleApproval: true, alertManagers: true });
    });

    it("keeps what is readable and defaults the rest", () => {
        expect(readLossPrevention({ secondPerson: false, outlierFactor: "lots", varianceTolerance: -5 })).toEqual({ ...LOSS_PREVENTION_DEFAULTS, secondPerson: false });
    });

    it("refuses settings that would switch the outlier check off", () => {
        expect(lossPreventionSchema.safeParse({ ...LOSS_PREVENTION_DEFAULTS, outlierFactor: 1 }).success).toBe(false);
        expect(lossPreventionSchema.safeParse({ ...LOSS_PREVENTION_DEFAULTS, outlierMinimum: 0 }).success).toBe(false);
    });

    it("a no-sale needs a reason", () => {
        const base = { id: "0196f1d2-0000-7000-8000-0000000000e1", venueId: "0196f1d2-0000-7000-8000-0000000000e2" };
        expect(noSaleInput.safeParse({ ...base, reason: "   " }).success).toBe(false);
        expect(noSaleInput.safeParse({ ...base, reason: " change for the float " }).data?.reason).toBe("change for the float");
    });
});

/**
 * A venue's own ways to pay and its tips, as money: every sum adds up to the
 * cent - a check split in parts with a tip on each, a tip pool shared among
 * the staff, a refund of a voucher that goes back in cash - and what the
 * drawer should hold follows each tender's rules.
 */

import { describe, expect, it } from "vitest";
import * as tenders from "@polaris-app/hospitality/src/model/tenders";
import { venueInput } from "@polaris-app/hospitality/src/model/schemas";
import { splitEvenly } from "@polaris-app/hospitality/src/model/pricing";
import en from "@polaris-app/hospitality/messages/en-US/hospitality.json";
import es from "@polaris-app/hospitality/messages/es-ES/hospitality.json";
import { optimisticRefund } from "@polaris-app/hospitality/src/screens/paid-checks";
import { refundProblem, refundable } from "@polaris-app/hospitality/src/model/refunds";
import { expectedCash, shiftReport, type ShiftPayment } from "@polaris-app/hospitality/src/model/cash";

const VOUCHER = "0196f1d2-0000-7000-8000-0000000000a1";
const GIFT = "0196f1d2-0000-7000-8000-0000000000a2";
const OLD = "0196f1d2-0000-7000-8000-0000000000a3";
const all: tenders.Tender[] = [
    // A paper meal voucher: in the drawer, change in cash, refunded in cash.
    { id: VOUCHER, name: "Ticket Restaurant", inDrawer: true, change: true, refundSameWay: false, archived: false },
    // A gift card: not in the drawer, no change, refunded back onto the card.
    { id: GIFT, name: "Gift card", inDrawer: false, change: false, refundSameWay: true, archived: false },
    { id: OLD, name: "Old voucher", inDrawer: false, change: true, refundSameWay: true, archived: true }
];
const voucher = tenders.tenderMethod(VOUCHER);
const gift = tenders.tenderMethod(GIFT);
const rules = { drawer: (m: string) => tenders.inDrawer(m, all), as: (m: string) => tenders.refundAs(m, all) };

/** A small deterministic generator, so the loops below are the same on every run. */
function lcg(seed: number) {
    let s = seed;
    return () => (s = (s * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
}

describe("venue tenders", () => {
    it("reads a stored column total: garbage rows are dropped, never a crash", () => {
        expect(tenders.readTenders(null)).toEqual([]);
        expect(tenders.readTenders("x")).toEqual([]);
        expect(tenders.readTenders([{ id: "no" }, 4, null, { id: GIFT, name: "Gift card" }])).toEqual([
            { id: GIFT, name: "Gift card", inDrawer: false, change: false, refundSameWay: true, archived: false }
        ]);
    });

    it("refuses two offered tenders with one name, but an archived one may share it", () => {
        const twin = { ...all[1]!, id: "0196f1d2-0000-7000-8000-0000000000a4", name: "gift CARD" };
        expect(tenders.tenderList.safeParse([...all, twin]).success).toBe(false);
        expect(tenders.tenderList.safeParse([...all, { ...twin, archived: true }]).success).toBe(true);
        expect(tenders.tendersProblem([...all, twin])).toBe("tenders.duplicate");
        expect(tenders.tendersProblem([...all, { ...twin, name: "  " }])).toBe("tenders.noName");
        expect(tenders.tendersProblem(all)).toBeNull();
        expect(tenders.nameTaken(all, " gift card ")).toBe(true);
        expect(tenders.nameTaken(all, "Gift card", GIFT)).toBe(false);
        expect(tenders.nameTaken(all, "Old voucher")).toBe(false);
    });

    it("keeps the rules: drawer, change, the way a refund goes back", () => {
        expect([tenders.inDrawer("cash", all), tenders.inDrawer(voucher, all), tenders.inDrawer(gift, all), tenders.inDrawer("card", all)]).toEqual([true, true, false, false]);
        expect([tenders.givesChange(voucher, all), tenders.givesChange(gift, all), tenders.givesChange("card", all)]).toEqual([true, false, false]);
        expect([tenders.refundAs(voucher, all), tenders.refundAs(gift, all), tenders.refundAs("card", all)]).toEqual(["cash", gift, "card"]);
        // A tender since removed from the list is nobody's: refunded the way it was stored, never in the drawer.
        const gone = tenders.tenderMethod("0196f1d2-0000-7000-8000-0000000000ff");
        expect([tenders.inDrawer(gone, all), tenders.refundAs(gone, all)]).toEqual([false, gone]);
    });

    it("names a stored method: a tender by its own name, archived included; an unknown one as Other", () => {
        const t = (key: never) => `[${key as string}]`;
        expect(tenders.methodLabel(gift, all, t)).toBe("Gift card");
        expect(tenders.methodLabel(tenders.tenderMethod(OLD), all, t)).toBe("Old voucher");
        expect(tenders.methodLabel("card", all, t)).toBe("[pay.methods.card]");
        expect(tenders.methodLabel(tenders.tenderMethod("0196f1d2-0000-7000-8000-0000000000ff"), all, t)).toBe("[pay.methods.other]");
    });

    it("offers presets that are valid tenders and never give change", () => {
        const keys = tenders.TENDER_PRESETS.map((p) => p.key);
        expect(keys).toEqual(["ticketRestaurant", "pluxee", "edenred", "giftCard", "houseAccount"]);
        for (const p of tenders.TENDER_PRESETS) {
            const name = p.name ?? (en.tenders as Record<string, string>)[p.key];
            expect(tenders.tenderSchema.safeParse({ id: GIFT, name, inDrawer: p.inDrawer, change: p.change, refundSameWay: p.refundSameWay }).success).toBe(true);
            expect(p.change).toBe(false);
        }
    });

    it("lets an older screen save a venue without touching its tenders or tips", () => {
        const parsed = venueInput.parse({ id: null, name: "Bar" });
        expect("tenders" in parsed || "tipsEnabled" in parsed || "tipPercents" in parsed).toBe(false);
    });
});

describe("tip percentages", () => {
    it("reads what is typed: 1 to 4 whole numbers from 1 to 50, sorted", () => {
        expect(tenders.typedPercents("10, 5")).toEqual([5, 10]);
        expect(tenders.typedPercents(" 5 10;15 ")).toEqual([5, 10, 15]);
        for (const bad of ["", " ", "0", "51", "5.5", "5,5", "a", "1,2,3,4,5", "-5"]) expect(tenders.typedPercents(bad)).toBeNull();
    });

    it("falls back to the defaults on an unreadable column", () => {
        expect(tenders.readTipPercents([5, 10])).toEqual([5, 10]);
        expect(tenders.readTipPercents([])).toEqual([5, 10, 15]);
        expect(tenders.readTipPercents("x")).toEqual([5, 10, 15]);
        expect(tenders.readTipPercents([0, 99])).toEqual([5, 10, 15]);
    });

    it("rounds a percentage tip to the cent", () => {
        expect(tenders.tipFor(1999, 10)).toBe(200);
        expect(tenders.tipFor(1234, 5)).toBe(62);
        expect(tenders.tipFor(0, 15)).toBe(0);
    });
});

describe("tip split among the staff", () => {
    it("shares always add up to the pool exactly, equal or by hours", () => {
        const next = lcg(7);
        for (let run = 0; run < 500; run++) {
            const total = Math.floor(next() * 100_000);
            const size = 1 + Math.floor(next() * 7);
            const people = Array.from({ length: size }, (_, i) => ({ name: `P${i}`, minutes: next() < 0.2 ? undefined : 1 + Math.floor(next() * 600) }));
            const { mode, shares } = tenders.splitTips(total, people);
            expect(mode).toBe(people.every((p) => (p.minutes ?? 0) > 0) ? "hours" : "equal");
            if (total > 0) expect(shares.reduce((s, x) => s + x.amount, 0)).toBe(total);
            for (const x of shares) expect(Number.isInteger(x.amount) && x.amount >= 0).toBe(true);
        }
    });

    it("splits by the minutes worked, odd cents included", () => {
        expect(tenders.splitTips(1000, [{ name: "Ana", minutes: 480 }, { name: "Luis", minutes: 240 }]).shares).toEqual([
            { name: "Ana", amount: 667 },
            { name: "Luis", amount: 333 }
        ]);
        expect(tenders.splitTips(100, [{ name: "Ana" }, { name: "Luis" }, { name: "Eva" }])).toEqual({
            mode: "equal",
            shares: [{ name: "Ana", amount: 34 }, { name: "Luis", amount: 33 }, { name: "Eva", amount: 33 }]
        });
        expect(tenders.splitTips(0, [{ name: "Ana" }]).shares).toEqual([]);
    });
});

describe("money invariants with tips and tenders", () => {
    it("a check split in parts, each with its own tip, adds up to the total and the tips exactly", () => {
        const next = lcg(11);
        for (let run = 0; run < 300; run++) {
            const total = 1 + Math.floor(next() * 50_000);
            const parts = 1 + Math.floor(next() * 6);
            const methods = ["cash", "card", voucher, gift];
            const payments: ShiftPayment[] = splitEvenly(total, parts).map((amount, i) => ({
                method: methods[i % methods.length]!,
                amount,
                tip: tenders.tipFor(amount, [0, 5, 10][i % 3]!),
                staff: "Ana"
            }));
            const tips = payments.reduce((s, p) => s + p.tip, 0);
            const report = shiftReport({ float: 0, orders: [{ total, discounts: 0, covers: 2, status: "paid", lines: [] }], payments, moves: [], drawer: rules.drawer });
            expect(report.byMethod.reduce((s, m) => s + m.amount, 0)).toBe(total);
            expect(report.tips).toBe(tips);
            expect(report.tipsByMethod.reduce((s, m) => s + m.amount, 0)).toBe(tips);
            expect(report.tipSplit.shares.reduce((s, x) => s + x.amount, 0)).toBe(report.tipSplit.amount);
            // What can go back is exactly what came in, per method, sale and tip apart.
            const back = refundable(payments, [], rules.as);
            expect(back.reduce((s, r) => s + r.amount, 0)).toBe(total);
            expect(back.reduce((s, r) => s + r.tip, 0)).toBe(tips);
            // The drawer holds what cash and the in-drawer voucher took, with their tips.
            const drawn = payments.filter((p) => rules.drawer(p.method)).reduce((s, p) => s + p.amount + p.tip, 0);
            expect(expectedCash(0, payments, [], [], [], rules.drawer)).toBe(drawn);
        }
    });

    it("a voucher worth more than the bill: the voucher is counted, the change leaves the drawer", () => {
        // 15.00 bill paid with a 20.00 voucher kept in the drawer: +20 voucher, -5 cash = 15.
        expect(expectedCash(10_000, [{ method: voucher, amount: 1500, tip: 0, tendered: 2000 }], [], [], [], rules.drawer)).toBe(11_500);
        // A change-giving tender that is not kept in the drawer: only the 5.00 change leaves it.
        const outside = [{ ...all[0]!, inDrawer: false }];
        const drawer = (m: string) => tenders.inDrawer(m, outside);
        expect(expectedCash(10_000, [{ method: voucher, amount: 1500, tip: 0, tendered: 2000 }], [], [], [], drawer)).toBe(9500);
    });

    it("refunds with tips: sale and tip go back apart, never more than was paid, the drawer follows", () => {
        const payments = [
            { method: voucher, amount: 2000, tip: 200 },
            { method: gift, amount: 1000, tip: 100 },
            { method: "card", amount: 500, tip: 50 }
        ];
        const left = refundable(payments, [], rules.as);
        // The voucher goes back in cash; the gift card onto the card.
        expect(left).toEqual([
            { method: "cash", accountId: null, amount: 2000, tip: 200 },
            { method: gift, accountId: null, amount: 1000, tip: 100 },
            { method: "card", accountId: null, amount: 500, tip: 50 }
        ]);
        const base = { accountId: null, lineIds: [], lines: [], payments, as: rules.as };
        expect(refundProblem({ ...base, method: "cash", amount: 2000, tip: 200, refunds: [] })).toBeNull();
        expect(refundProblem({ ...base, method: "cash", amount: 2000, tip: 201, refunds: [] })).toBe("refund.tooMuch");
        // Asked back the voucher's own way when it refunds in cash: there is nothing that way.
        expect(refundProblem({ ...base, method: voucher, amount: 100, refunds: [] })).toBe("refund.tooMuch");
        // The tip alone, after the whole sale went back.
        const saleBack = [{ method: gift, amount: 1000 }];
        expect(refundProblem({ ...base, method: gift, amount: 0, tip: 100, refunds: saleBack })).toBeNull();
        expect(refundable(payments, [...saleBack, { method: gift, amount: 0, tip: 100 }], rules.as).map((r) => r.method)).toEqual(["cash", "card"]);
        // Everything given back: nothing is left, and the drawer lost the cash refund with its tip.
        const everything = left.map((r) => ({ method: r.method, amount: r.amount, tip: r.tip }));
        expect(refundable(payments, everything, rules.as)).toEqual([]);
        const report = shiftReport({ float: 0, orders: [], payments, moves: [], refunds: everything, drawer: rules.drawer });
        expect(report.refunded).toBe(3500);
        expect(report.tipsRefunded).toBe(350);
        expect(report.tipSplit.amount).toBe(0);
        expect(report.expected).toBe(0);
    });

    it("draws a refund with its tip before the server answers, and drops a way with nothing left", () => {
        const check = {
            id: "o",
            refunded: 0,
            lines: [],
            refundable: [{ method: gift, accountId: null, amount: 1000, tip: 100 }]
        } as unknown as Parameters<typeof optimisticRefund>[0];
        const half = optimisticRefund(check, { method: gift, accountId: null }, 1000, [], 0);
        expect(half.refunded).toBe(1000);
        expect(half.refundable).toEqual([{ method: gift, accountId: null, amount: 0, tip: 100 }]);
        const done = optimisticRefund(half, { method: gift, accountId: null }, 0, [], 100);
        expect(done.refunded).toBe(1100);
        expect(done.refundable).toEqual([]);
    });
});

describe("tenders and tips copy", () => {
    it("has every key in both languages, Spanish with its accents", () => {
        for (const group of ["tenders", "tips"] as const) {
            expect(Object.keys(es[group]).sort()).toEqual(Object.keys(en[group]).sort());
        }
        expect(es.tenders.inDrawer).toBe("Se guarda en el cajón");
        expect(es.tenders.add).toBe("Añadir");
        expect(es.tips.badPercents).toContain("Números");
        expect(es.refund.tipBack).toContain("también");
    });
});

describe("tips offered at payment", () => {
    it("keeps the 5% and 10% of before for a venue that says nothing about tips, and follows the setting otherwise", () => {
        expect(tenders.offeredTips({})).toEqual([5, 10]);
        expect(tenders.offeredTips({ tipsEnabled: true, tipPercents: [5, 10] })).toEqual([5, 10]);
        expect(tenders.offeredTips({ tipsEnabled: true, tipPercents: [15, 5, 10] })).toEqual([5, 10, 15]);
        expect(tenders.offeredTips({ tipsEnabled: false, tipPercents: [5, 10] })).toEqual([]);
        expect(tenders.offeredTips(null)).toEqual([5, 10]);
    });
});

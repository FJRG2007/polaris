/**
 * Offers, surcharges, service charge and selling hours: the cases a bar
 * meets every day, then the invariants fuzzed - totals exact to the cent, no
 * line below zero, the same lines in any order give the same result.
 */

import { describe, expect, it } from "vitest";
import { lineTotal, orderTotals, type PricedLine } from "@polaris-app/hospitality/src/model/pricing";
import { clockAt, inWindow, soldNow, venueZone } from "@polaris-app/hospitality/src/model/availability";
import { applyPromotions, eligible, promotionSchema, surchargeOf, type Promotion, type PromoLine, type PromoContext } from "@polaris-app/hospitality/src/model/promotions";

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BEER = P(1);
const TAPA = P(2);
const DRINKS = P(10);
const FOOD = P(11);

function promo(over: Partial<Promotion>): Promotion {
    return {
        id: P(900), name: "Offer", kind: "percent", value: 0, buy: 0, pay: 0, productIds: [], categoryIds: [], slots: [], days: [],
        fromMinute: null, toMinute: null, startsOn: null, endsOn: null, channels: [], code: null, manual: false, active: true, position: 0, ...over
    };
}

// Wednesday 2026-11-25 19:00 in Madrid.
const AT = Date.UTC(2026, 10, 25, 18, 0);
const line = (id: string, productId: string, categoryId: string, unitPrice: number, quantity = 1, orderedAt = AT): PromoLine => ({ id, productId, categoryId, unitPrice, quantity, orderedAt });
const ctx: PromoContext = { channel: "dineIn", zone: "Europe/Madrid" };

describe("hospitality offers", () => {
    it("2x1 gives the cheaper of each pair free, 3x2 the cheapest of each three", () => {
        const twoForOne = promo({ kind: "multibuy", buy: 2, pay: 1, productIds: [BEER] });
        const r = applyPromotions([line("a", BEER, DRINKS, 250, 3)], [twoForOne], ctx);
        expect(r.lines.get("a")?.off).toBe(250);
        const threeForTwo = promo({ kind: "multibuy", buy: 3, pay: 2, categoryIds: [DRINKS] });
        const mixed = applyPromotions([line("a", BEER, DRINKS, 300), line("b", BEER, DRINKS, 200), line("c", BEER, DRINKS, 100)], [threeForTwo], ctx);
        expect(mixed.lines.get("c")?.off).toBe(100);
        expect(mixed.applied[0]?.off).toBe(100);
    });

    it("a menu at a fixed price takes off what its courses cost above it", () => {
        const menu = promo({ kind: "combo", value: 1000, slots: [{ productIds: [BEER], categoryIds: [] }, { productIds: [], categoryIds: [FOOD] }] });
        const r = applyPromotions([line("a", BEER, DRINKS, 300, 2), line("b", TAPA, FOOD, 900)], [menu], ctx);
        const off = [...r.lines.values()].reduce((s, x) => s + x.off, 0);
        expect(off).toBe(200);
    });

    it("happy hour counts each line at the moment it was ordered, on the venue's clock", () => {
        const happy = promo({ kind: "percent", value: 5000, days: [3], fromMinute: 18 * 60, toMinute: 20 * 60 });
        const before = Date.UTC(2026, 10, 25, 16, 30); // 17:30 in Madrid
        const r = applyPromotions([line("in", BEER, DRINKS, 300, 1, AT), line("out", BEER, DRINKS, 300, 1, before)], [happy], ctx);
        expect(r.lines.get("in")?.off).toBe(150);
        expect(r.lines.has("out")).toBe(false);
    });

    it("a code, a manual offer, a channel and dates have to match", () => {
        const l = line("a", BEER, DRINKS, 400);
        expect(eligible(promo({ code: "VERANO" }), l, ctx)).toBe(false);
        expect(eligible(promo({ code: "VERANO" }), l, { ...ctx, code: " verano " })).toBe(true);
        expect(eligible(promo({ manual: true }), l, ctx)).toBe(false);
        expect(eligible(promo({ manual: true }), l, { ...ctx, manualIds: [P(900)] })).toBe(true);
        expect(eligible(promo({ channels: ["takeaway"] }), l, ctx)).toBe(false);
        expect(eligible(promo({ endsOn: "2026-11-24" }), l, ctx)).toBe(false);
        expect(eligible(promo({ startsOn: "2026-11-25", endsOn: "2026-11-25" }), l, ctx)).toBe(true);
        expect(eligible(promo({}), { ...l, discount: { kind: "percent", value: 1000 } }, ctx)).toBe(false);
    });

    it("by default only the best single offer applies; stacking applies each to untouched lines", () => {
        const ten = promo({ id: P(901), name: "Ten", kind: "percent", value: 1000 });
        const twoForOne = promo({ id: P(902), name: "2x1", kind: "multibuy", buy: 2, pay: 1, productIds: [BEER], position: 1 });
        const lines = [line("a", BEER, DRINKS, 300, 2), line("b", TAPA, FOOD, 500)];
        const best = applyPromotions(lines, [ten, twoForOne], ctx);
        expect(best.applied.map((a) => a.name)).toEqual(["2x1"]);
        expect(best.lines.has("b")).toBe(false);
        const stacked = applyPromotions(lines, [ten, twoForOne], { ...ctx, stacking: "stack" });
        expect(stacked.applied.map((a) => a.name)).toEqual(["Ten"]);
        expect(stacked.lines.get("b")?.off).toBe(50);
    });

    it("validates what a manager saves", () => {
        expect(promotionSchema.safeParse({ name: "2x1", kind: "multibuy", value: 0, buy: 2, pay: 2 }).success).toBe(false);
        expect(promotionSchema.safeParse({ name: "2x1", kind: "multibuy", value: 0, buy: 2, pay: 1 }).success).toBe(true);
        expect(promotionSchema.safeParse({ name: "x", kind: "percent", value: 10_001 }).success).toBe(false);
        expect(promotionSchema.safeParse({ name: "x", kind: "combo", value: 900, slots: [{}] }).success).toBe(false);
        expect(promotionSchema.parse({ name: "x", kind: "amount", value: 50, code: " abc " }).code).toBe("ABC");
    });
});

describe("hospitality surcharges, service charge and hours", () => {
    it("a terrace surcharge per item, percent or fixed, and none for none", () => {
        expect(surchargeOf(250, 2, { surchargeKind: "amount", surchargeValue: 20 })).toBe(40);
        expect(surchargeOf(333, 3, { surchargeKind: "percent", surchargeValue: 1000 })).toBe(100);
        expect(surchargeOf(250, 2, { surchargeKind: "none", surchargeValue: 20 })).toBe(0);
        expect(surchargeOf(250, 2, null)).toBe(0);
    });

    it("the service charge goes on after the order discount and is taxed with the lines", () => {
        const lines: PricedLine[] = [{ unitPrice: 1000, quantity: 1, taxRateBp: 1000 }, { unitPrice: 500, quantity: 1, taxRateBp: 2100, surcharge: 50, promoOff: 100 }];
        const t = orderTotals(lines, { kind: "amount", value: 150, reason: "" }, true, 1000);
        expect(t.subtotal).toBe(1450);
        expect(t.promotions).toBe(100);
        expect(t.surcharges).toBe(50);
        expect(t.service).toBe(130);
        expect(t.total).toBe(1430);
        expect(t.taxes.reduce((s, x) => s + x.base + x.amount, 0)).toBe(t.total);
    });

    it("sells a product only in its hours and channels", () => {
        const clock = clockAt(AT, "Europe/Madrid");
        expect(clock).toEqual({ day: 3, minute: 19 * 60, date: "2026-11-25" });
        expect(soldNow({ days: [], from: 12 * 60, to: 16 * 60, channels: [] }, clock, "dineIn")).toBe(false);
        expect(soldNow({ days: [], from: 18 * 60, to: 2 * 60, channels: [] }, clock, "dineIn")).toBe(true);
        expect(soldNow({ days: [], from: null, to: null, channels: ["takeaway"] }, clock, "dineIn")).toBe(false);
        expect(soldNow(null, clock, "takeaway")).toBe(true);
        expect(inWindow([], 22 * 60, 2 * 60, { day: 0, minute: 60, date: "" })).toBe(true);
        expect(venueZone({ timeZone: "", country: "ES" })).toBe("Europe/Madrid");
        expect(venueZone({ timeZone: "Not/AZone", country: "" })).toBe("UTC");
    });
});

/** mulberry32: a failure prints a seed that reproduces it. */
function random(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

describe("hospitality pricing invariants, fuzzed", () => {
    it("offers never take a line below zero, are deterministic, and totals add up to the cent", () => {
        for (let seed = 1; seed <= 400; seed += 1) {
            const next = random(seed);
            const int = (max: number) => Math.floor(next() * (max + 1));
            const lines = Array.from({ length: 1 + int(8) }, (_, i) => line(`l${i}`, [BEER, TAPA][int(1)]!, [DRINKS, FOOD][int(1)]!, int(3000), 1 + int(4), AT - int(10) * 3_600_000));
            const promos: Promotion[] = Array.from({ length: int(4) }, (_, i) => {
                const kind = (["multibuy", "combo", "percent", "amount"] as const)[int(3)]!;
                return promo({
                    id: P(800 + i), name: `p${i}`, kind, position: int(3),
                    value: kind === "percent" ? 1 + int(9_999) : int(2000), buy: 2 + int(2), pay: 1,
                    slots: [{ productIds: [BEER], categoryIds: [] }, { productIds: [], categoryIds: [FOOD] }],
                    fromMinute: int(1) ? int(1439) : null, toMinute: int(1439)
                });
            });
            const stacking = int(1) ? "stack" : "best";
            const result = applyPromotions(lines, promos, { ...ctx, stacking });
            const again = applyPromotions([...lines].reverse(), [...promos].reverse(), { ...ctx, stacking });
            expect([...again.lines.entries()].sort(), `seed ${seed}`).toEqual([...result.lines.entries()].sort());
            const priced: PricedLine[] = lines.map((l) => ({ ...l, discount: null, taxRateBp: [0, 1000, 2100][int(2)]!, promoOff: result.lines.get(l.id)?.off ?? 0, surcharge: int(1) ? int(300) : 0 }));
            for (const l of priced) expect(lineTotal(l), `seed ${seed}`).toBeGreaterThanOrEqual(0);
            const t = orderTotals(priced, int(1) ? { kind: "percent", value: int(10_000), reason: "" } : null, int(1) === 1, int(2000));
            expect(t.total, `seed ${seed}`).toBeGreaterThanOrEqual(0);
            expect(Number.isInteger(t.total) && Number.isInteger(t.service), `seed ${seed}`).toBe(true);
            const base = t.taxes.reduce((s, x) => s + x.base, 0);
            const tax = t.taxes.reduce((s, x) => s + x.amount, 0);
            if (t.taxIncluded) expect(base + tax, `seed ${seed}`).toBe(t.total);
            else expect(t.subtotal - t.orderDiscount + t.service + tax, `seed ${seed}`).toBe(t.total);
            expect(t.promotions, `seed ${seed}`).toBe(result.applied.reduce((s, a) => s + a.off, 0));
        }
    });
});

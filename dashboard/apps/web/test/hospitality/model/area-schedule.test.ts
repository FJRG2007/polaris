/**
 * Selling hours per area (owner, 2026-12-07): on top of a product's own hours
 * and its category's, an area can give a product hours of its own ("no paella
 * on the terrace after 16:00"). The till, the server and the guest menu read
 * them through the same `onSaleNow`; a product with no area hours sells as it
 * did before.
 */

import { describe, expect, it } from "vitest";
import { onSaleAt } from "@polaris-app/hospitality/src/model/check-view";
import { hoursOf, pricesOf } from "@polaris-app/hospitality/src/lib/pricing";
import { areaHoursInput } from "@polaris-app/hospitality/src/model/pricing-schemas";
import { projectMenu, type MenuSource } from "@polaris-app/hospitality/src/model/public-menu";
import { onSaleNow, scheduleFrom, type Clock } from "@polaris-app/hospitality/src/model/availability";

const at = (day: number, hhmm: string): Clock => {
    const [h, m] = hhmm.split(":").map(Number);
    return { day, minute: h! * 60 + m!, date: "2026-12-07" };
};

const lunchOnly = scheduleFrom([{ days: [], from: 13 * 60, to: 16 * 60 }], []);
const weekends = scheduleFrom([{ days: [0, 6], from: null, to: null }], []);

describe("area hours on top of the product's own", () => {
    it("sells whenever the product does when the area gave it no hours", () => {
        expect(onSaleNow(null, null, at(1, "18:00"), "dineIn")).toBe(true);
        expect(onSaleNow(null, null, at(1, "18:00"), "dineIn", null)).toBe(true);
        expect(onSaleNow(null, null, at(1, "18:00"), "dineIn", undefined)).toBe(true);
    });

    it("is off in the area outside its hours there", () => {
        expect(onSaleNow(null, null, at(1, "14:00"), "dineIn", lunchOnly)).toBe(true);
        expect(onSaleNow(null, null, at(1, "17:00"), "dineIn", lunchOnly)).toBe(false);
    });

    it("needs every layer to allow it: product, category and area", () => {
        // Weekends only in the category, lunch only in the area: Saturday lunch, nothing else.
        expect(onSaleNow(null, weekends, at(6, "14:00"), "dineIn", lunchOnly)).toBe(true);
        expect(onSaleNow(null, weekends, at(6, "20:00"), "dineIn", lunchOnly)).toBe(false);
        expect(onSaleNow(null, weekends, at(1, "14:00"), "dineIn", lunchOnly)).toBe(false);
        expect(onSaleNow(lunchOnly, null, at(6, "20:00"), "dineIn", weekends)).toBe(false);
    });

    it("honours the area hours' channels", () => {
        const terraceDineIn = scheduleFrom([{ days: [], from: null, to: null }], ["dineIn"]);
        expect(onSaleNow(null, null, at(1, "12:00"), "dineIn", terraceDineIn)).toBe(true);
        expect(onSaleNow(null, null, at(1, "12:00"), "takeaway", terraceDineIn)).toBe(false);
    });

    it("is what the order screen grays out, on the venue's clock", () => {
        // 2026-12-07 15:30 UTC is 16:30 in Madrid: past the terrace's lunch.
        const when = Date.UTC(2026, 11, 7, 15, 30);
        expect(onSaleAt(null, "Europe/Madrid", "dineIn", when, null, lunchOnly)).toBe(false);
        expect(onSaleAt(null, "Europe/Madrid", "dineIn", when, null, undefined)).toBe(true);
    });
});

describe("an area's override rows", () => {
    const rows = [
        { productId: "a", price: 450, schedule: null },
        { productId: "b", price: null, schedule: lunchOnly },
        { productId: "c", price: 300, schedule: { days: [9] } },
        { productId: "d", price: 200, schedule: weekends }
    ];

    it("keeps only the rows that set a price as prices (hours-only rows inherit)", () => {
        expect(pricesOf(rows)).toEqual({ a: 450, c: 300, d: 200 });
    });

    it("reads hours total: an unreadable one is left out, which is always", () => {
        const hours = hoursOf(rows);
        expect(Object.keys(hours).sort()).toEqual(["b", "d"]);
        expect(hours.b).toMatchObject({ from: 13 * 60, to: 16 * 60 });
    });
});

describe("the guest menu of a table in the area", () => {
    const source = (hours: ReturnType<typeof hoursOf>[string] | undefined): MenuSource => ({
        venue: { name: "Bar", timeZone: "UTC", country: "", currency: "EUR" } as MenuSource["venue"],
        categories: [{ id: "cat", name: "Rice", schedule: null } as MenuSource["categories"][number]],
        products: [{ id: "paella", categoryId: "cat", name: "Paella", description: "", price: 1_800, available: true, areaId: null, schedule: null, imageUrl: null, allergens: [], translations: null, dayPrices: null } as unknown as MenuSource["products"][number]],
        overrides: [],
        picture: () => null,
        item: () => ({ listed: true, price: 1_800, available: true, ...(hours ? { hours } : {}) })
    });

    it("leaves a dish out of the menu outside the area's hours", () => {
        const late = Date.UTC(2026, 11, 7, 18, 0);
        expect(projectMenu(source(lunchOnly), late).products.map((p) => p.id)).toEqual([]);
        expect(projectMenu(source(undefined), late).products.map((p) => p.id)).toEqual(["paella"]);
        expect(projectMenu(source(lunchOnly), Date.UTC(2026, 11, 7, 14, 0)).products.map((p) => p.id)).toEqual(["paella"]);
    });
});

describe("the input that saves them", () => {
    const ids = { areaId: "0190f1d2-0000-7000-8000-000000000001", productId: "0190f1d2-0000-7000-8000-000000000002" };

    it("takes a schedule or null, and refuses anything else", () => {
        expect(areaHoursInput.safeParse({ ...ids, schedule: lunchOnly }).success).toBe(true);
        expect(areaHoursInput.safeParse({ ...ids, schedule: null }).success).toBe(true);
        expect(areaHoursInput.safeParse({ ...ids, schedule: { from: 2_000 } }).success).toBe(false);
        expect(areaHoursInput.safeParse({ ...ids, areaId: "terrace", schedule: null }).success).toBe(false);
    });
});

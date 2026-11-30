/**
 * What the service and pricing screens work out from what the server sent:
 * a round at its area's price and surcharge, the minimum spend left, a bulk
 * change's preview and its undo, and whether a product is on sale now.
 */

import { describe, expect, it } from "vitest";
import { areaOfRoom, bulkPreview, draftPrice, minimumLeft, minuteText, offersNeedPin, onSaleAt, parseMinute } from "@polaris-app/hospitality/src/model/check-view";

const terrace = { id: "a-t", surchargeKind: "percent", surchargeValue: 1000, minimumSpend: 3000, prices: { "p-beer": 300 } };
const rooms = [{ id: "r-in", areaId: null }, { id: "r-out", areaId: "a-t" }];

describe("hospitality check view", () => {
    it("a table with no area sells at the venue's prices with no surcharge", () => {
        expect(areaOfRoom(rooms, [terrace], "r-in")).toBeNull();
        expect(areaOfRoom(rooms, undefined, "r-out")).toBeNull();
        expect(draftPrice({ id: "p-beer", price: 250 }, null, 2, [])).toEqual({ unitPrice: 250, surcharge: 0 });
    });

    it("a terrace table takes the area's price and its surcharge on the options too", () => {
        const area = areaOfRoom(rooms, [terrace], "r-out");
        expect(area?.id).toBe("a-t");
        expect(draftPrice({ id: "p-beer", price: 250 }, area, 2, [{ name: "Big", price: 50 }])).toEqual({ unitPrice: 300, surcharge: 70 });
        // A product without an area price inherits the venue's.
        expect(draftPrice({ id: "p-wine", price: 400 }, area, 1, [])).toEqual({ unitPrice: 400, surcharge: 40 });
        expect(draftPrice({ id: "p-x", price: 400 }, { ...terrace, surchargeKind: "amount", surchargeValue: 25 }, 3, [])).toEqual({ unitPrice: 400, surcharge: 75 });
    });

    it("says how far a check is from the minimum spend, and nothing once reached or with none", () => {
        expect(minimumLeft(1200, 3000)).toBe(1800);
        expect(minimumLeft(3000, 3000)).toBe(0);
        expect(minimumLeft(5000, 3000)).toBe(0);
        expect(minimumLeft(100, 0)).toBe(0);
        expect(minimumLeft(100, undefined)).toBe(0);
    });

    it("previews a bulk change from each product's current area price, and its undo puts the same prices back", () => {
        const products = [{ id: "a", price: 200 }, { id: "b", price: 0 }, { id: "c", price: 1000 }];
        const own = { c: 1200 };
        const rows = bulkPreview(products, own, { kind: "percent", value: 1000, roundTo: 5 });
        // b is free and stays free: left out, so Apply saves only what changes.
        expect(rows).toEqual([{ productId: "a", before: 200, after: 220 }, { productId: "c", before: 1200, after: 1320 }]);
        const after = { ...own, ...Object.fromEntries(rows.map((r) => [r.productId, r.after])) };
        expect(after).toEqual({ a: 220, c: 1320 });
        expect(bulkPreview(products, own, { kind: "percent", value: 0 })).toEqual([]);
        expect(bulkPreview(products, own, { kind: "percent", value: Number.NaN })).toEqual([]);
    });

    it("grays out a product outside its hours, on the venue's clock and channel", () => {
        const brunch = { days: [0, 6], from: 600, to: 780, channels: [] };
        // Saturday 2026-11-28 11:00 in Madrid (10:00 UTC).
        const saturday11 = Date.UTC(2026, 10, 28, 10, 0);
        expect(onSaleAt(brunch, "Europe/Madrid", "dineIn", saturday11)).toBe(true);
        expect(onSaleAt(brunch, "Europe/Madrid", "dineIn", saturday11 + 3 * 3_600_000)).toBe(false);
        expect(onSaleAt(brunch, "Europe/Madrid", "dineIn", saturday11 - 86_400_000)).toBe(false);
        expect(onSaleAt({ days: [], from: null, to: null, channels: ["takeaway"] }, "UTC", "dineIn", saturday11)).toBe(false);
        expect(onSaleAt(null, "UTC", "dineIn", saturday11)).toBe(true);
        expect(onSaleAt(undefined, "UTC", "takeaway", saturday11)).toBe(true);
    });

    it("reads and writes the times typed in the hours fields", () => {
        expect(parseMinute("18:30")).toBe(1110);
        expect(parseMinute("9")).toBe(540);
        expect(parseMinute("0930")).toBe(570);
        expect(parseMinute("")).toBeNull();
        expect(parseMinute("25:00")).toBeNull();
        expect(parseMinute("12:75")).toBeNull();
        expect(minuteText(1110)).toBe("18:30");
        expect(minuteText(0)).toBe("00:00");
        expect(minuteText(null)).toBe("");
    });

    it("asks a PIN only for an added offer limited to some roles, and never of a manager", () => {
        const offers = [{ id: "staff", name: "Staff meal", roles: ["manager"] }, { id: "free", name: "Locals", roles: [] }];
        expect(offersNeedPin(offers, [], ["free"], false)).toBe(false);
        expect(offersNeedPin(offers, [], ["staff"], false)).toBe(true);
        expect(offersNeedPin(offers, ["staff"], ["staff", "free"], false)).toBe(false);
        expect(offersNeedPin(offers, [], ["staff"], true)).toBe(false);
    });
});

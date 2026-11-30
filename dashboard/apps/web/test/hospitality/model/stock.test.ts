/**
 * Stock arithmetic: units and their conversions, what a recipe costs and the
 * margin it leaves, what a sold line takes (recipe, chosen options, an item
 * sold as it is), the low-stock crossing told once, the dishes sold out and
 * put back by stock, a count's variance and its cost, the weighted average
 * cost of a delivery, a purchase order's status, what to order, and the
 * spreadsheet reader.
 */

import { describe, expect, it } from "vitest";
import { compatible, convert, costOf, fromBase, parseQuantity, roundQuantity, toBase } from "@polaris-app/hospitality/src/model/stock-units";
import {
    averageCost,
    canMake,
    consumption,
    countVariance,
    crossing,
    holdChanges,
    marginBp,
    needsOf,
    netPrice,
    receivedStatus,
    recipeCost,
    suggestPurchase,
    totalsByItem
} from "@polaris-app/hospitality/src/model/stock";
import { readStockRows, readUnitWord } from "@polaris-app/hospitality/src/model/stock-import";

describe("stock units", () => {
    it("stores everything in its base unit and shows it back in any unit of the same kind", () => {
        expect(toBase(1.5, "kg")).toBe(1500);
        expect(toBase(0.33, "l")).toBe(330);
        expect(toBase(2, "unit")).toBe(2);
        expect(fromBase(250, "kg")).toBe(0.25);
        expect(convert(500, "g", "kg")).toBe(0.5);
        expect(convert(1, "l", "ml")).toBe(1000);
    });

    it("never mixes a mass with a volume or a count", () => {
        expect(compatible("g", "kg")).toBe(true);
        expect(compatible("g", "ml")).toBe(false);
        expect(convert(1, "kg", "l")).toBeNull();
        expect(convert(1, "unit", "g")).toBeNull();
    });

    it("rounds to a thousandth, so a long sum does not drift", () => {
        let total = 0;
        for (let i = 0; i < 1000; i += 1) total = roundQuantity(total + 0.1);
        expect(total).toBe(100);
        expect(roundQuantity(-0.0001)).toBe(0);
    });

    it("costs a quantity in base units at a price per the item's unit", () => {
        // 180 g of flour at 0.85 a kilo.
        expect(costOf(180, "kg", 85)).toBeCloseTo(15.3);
        expect(costOf(2, "unit", 55)).toBe(110);
    });

    it("reads quantities as people type them", () => {
        expect(parseQuantity("1,5")).toBe(1.5);
        expect(parseQuantity(" 2.25 ")).toBe(2.25);
        expect(parseQuantity("-3")).toBeNull();
        expect(parseQuantity("-3", true)).toBe(-3);
        expect(parseQuantity("abc")).toBeNull();
        expect(parseQuantity("")).toBeNull();
    });
});

describe("recipe costing", () => {
    it("adds every row at its item's cost and rounds once", () => {
        const cost = recipeCost([
            { quantity: 180, unit: "kg", cost: 85 }, // 15.3
            { quantity: 120, unit: "l", cost: 900 }, // 108
            { quantity: 1, unit: "unit", cost: 25 } // 25
        ]);
        expect(cost).toBe(148);
    });

    it("takes the margin on the price without tax", () => {
        // 11.00 with 10 % included is 10.00 net; a cost of 3.00 leaves 70 %.
        expect(netPrice(1100, 1000, true)).toBe(1000);
        expect(marginBp(1100, 1000, true, 300)).toBe(7000);
        expect(marginBp(1000, 1000, false, 300)).toBe(7000);
        expect(marginBp(1100, 1000, true, 1200)).toBe(-2000);
        expect(marginBp(0, 1000, true, 100)).toBeNull();
    });
});

describe("what a sold line takes", () => {
    const recipes = [
        { productId: "burger", optionId: "", itemId: "bun", quantity: 1 },
        { productId: "burger", optionId: "", itemId: "beef", quantity: 180 },
        { productId: "burger", optionId: "cheese", itemId: "cheddar", quantity: 20 },
        { productId: "burger", optionId: "double", itemId: "beef", quantity: 180 }
    ];
    const resale = [{ productId: "beer", itemId: "bottle", unit: "unit" as const }, { productId: "wine", itemId: "wine-l", unit: "l" as const }];
    const options = new Map([["burger", [{ id: "cheese", name: "Cheese" }, { id: "double", name: "Double" }]]]);

    it("takes the recipe per unit sold", () => {
        const takes = consumption([{ id: "l1", productId: "burger", quantity: 2, modifiers: [] }], recipes, resale, options);
        expect(takes).toEqual([
            { lineId: "l1", itemId: "bun", quantity: 2 },
            { lineId: "l1", itemId: "beef", quantity: 360 }
        ]);
    });

    it("adds the recipe of each chosen option, found by its name on the line", () => {
        const takes = consumption([{ id: "l1", productId: "burger", quantity: 1, modifiers: [{ name: "Cheese" }, { name: "Double" }] }], recipes, resale, options);
        expect(totalsByItem(takes)).toEqual(new Map([["bun", 1], ["beef", 360], ["cheddar", 20]]));
    });

    it("takes one of the item a product with no recipe is sold as", () => {
        const takes = consumption(
            [{ id: "b", productId: "beer", quantity: 3, modifiers: [] }, { id: "w", productId: "wine", quantity: 1, modifiers: [] }],
            recipes,
            resale,
            options
        );
        expect(takes).toEqual([
            { lineId: "b", itemId: "bottle", quantity: 3 },
            { lineId: "w", itemId: "wine-l", quantity: 1000 }
        ]);
    });

    it("takes nothing for a product with neither, an option it does not know, or a line with no product", () => {
        expect(consumption([{ id: "x", productId: "coffee", quantity: 1, modifiers: [{ name: "Oat milk" }] }], recipes, resale, options)).toEqual([]);
        expect(consumption([{ id: "x", productId: null, quantity: 1, modifiers: [] }], recipes, resale, options)).toEqual([]);
    });
});

describe("the low-stock alert", () => {
    it("is raised once per crossing: when it reaches the threshold, not again until it rose above", () => {
        expect(crossing(10, 5, false)).toBeNull();
        expect(crossing(5, 5, false)).toBe("down");
        // Every later sale under the threshold: already told.
        expect(crossing(4, 5, true)).toBeNull();
        expect(crossing(0, 5, true)).toBeNull();
        // A delivery puts it back above: the next crossing is a new one.
        expect(crossing(20, 5, true)).toBe("up");
        expect(crossing(3, 5, false)).toBe("down");
    });

    it("clears the crossing when the threshold is taken away", () => {
        expect(crossing(0, null, true)).toBe("up");
        expect(crossing(0, null, false)).toBeNull();
    });
});

describe("sold out by stock", () => {
    const recipes = [
        { productId: "tortilla", optionId: "", itemId: "eggs", quantity: 6 },
        { productId: "tortilla", optionId: "", itemId: "potato", quantity: 400 }
    ];
    const resale = [{ productId: "beer", itemId: "bottle", unit: "unit" as const }];

    it("knows what one more needs, from the recipe or the item it is sold as", () => {
        expect(needsOf("tortilla", recipes, resale)).toEqual([{ itemId: "eggs", quantity: 6 }, { itemId: "potato", quantity: 400 }]);
        expect(needsOf("beer", recipes, resale)).toEqual([{ itemId: "bottle", quantity: 1 }]);
        expect(needsOf("coffee", recipes, resale)).toEqual([]);
    });

    it("holds a dish that cannot be made, and lifts only what it held once it can", () => {
        const products = [
            { productId: "tortilla", needs: needsOf("tortilla", recipes, resale) },
            { productId: "beer", needs: needsOf("beer", recipes, resale) },
            { productId: "coffee", needs: [] }
        ];
        const empty = new Map([["eggs", 5], ["potato", 2000], ["bottle", 0]]);
        expect(canMake(products[0]!.needs, empty)).toBe(false);
        expect(holdChanges(products, empty, new Set())).toEqual({ hold: ["tortilla", "beer"], lift: [] });
        // Held already: nothing again.
        expect(holdChanges(products, empty, new Set(["tortilla", "beer"]))).toEqual({ hold: [], lift: [] });
        const restocked = new Map([["eggs", 30], ["potato", 2000], ["bottle", 24]]);
        expect(holdChanges(products, restocked, new Set(["tortilla", "beer"]))).toEqual({ hold: [], lift: ["tortilla", "beer"] });
        // Never held by stock (a person sold it out): never lifted here.
        expect(holdChanges(products, restocked, new Set())).toEqual({ hold: [], lift: [] });
    });
});

describe("a count's variance", () => {
    it("is counted minus what the stock says, at cost, for counted items only", () => {
        const found = countVariance([
            { itemId: "beer", counted: 22, expected: 24, unit: "unit", cost: 55 },
            { itemId: "flour", counted: 13_000, expected: 12_500, unit: "kg", cost: 85 },
            { itemId: "salt", counted: null, expected: 900, unit: "kg", cost: 40 }
        ]);
        expect(found.lines).toEqual([
            { itemId: "beer", variance: -2, value: -110 },
            { itemId: "flour", variance: 500, value: 43 }
        ]);
        expect(found.value).toBe(-67);
        expect(found.counted).toBe(2);
    });
});

describe("cost of a delivery", () => {
    it("is the weighted average of what was on hand and what arrived", () => {
        // 10 kg at 1.00 and 30 kg at 2.00: 1.75 a kilo.
        expect(averageCost(10_000, 100, 30_000, 200)).toBe(175);
    });

    it("is the new price when nothing (or less than nothing) was on hand", () => {
        expect(averageCost(0, 100, 5, 120)).toBe(120);
        expect(averageCost(-3, 100, 5, 120)).toBe(120);
        expect(averageCost(5, 100, 0, 120)).toBe(100);
    });

    it("leaves an order partly or wholly received", () => {
        expect(receivedStatus([{ quantity: 10, received: 0 }], "sent")).toBe("sent");
        expect(receivedStatus([{ quantity: 10, received: 4 }, { quantity: 5, received: 0 }], "sent")).toBe("partial");
        expect(receivedStatus([{ quantity: 10, received: 10 }, { quantity: 5, received: 6 }], "partial")).toBe("received");
    });
});

describe("what to order", () => {
    it("tops up what is at or under its threshold to its par level, in whole units, per supplier", () => {
        const groups = suggestPurchase([
            { itemId: "flour", supplierId: "s1", onHand: 4_200, low: 5_000, par: 20_000, unit: "kg", cost: 85 },
            { itemId: "beer", supplierId: "s2", onHand: 10, low: 24, par: null, unit: "unit", cost: 55 },
            { itemId: "salt", supplierId: "s1", onHand: 3_000, low: 1_000, par: 5_000, unit: "kg", cost: 40 },
            { itemId: "lemons", supplierId: null, onHand: 0, low: 10, par: 30, unit: "unit", cost: 20 },
            { itemId: "oil", supplierId: "s1", onHand: 1_000, low: null, par: 10_000, unit: "l", cost: 400 }
        ]);
        // 15.8 kg short: 16 kg. No par: twice the threshold.
        expect(groups.get("s1")).toEqual([{ itemId: "flour", quantity: 16_000, unitCost: 85 }]);
        expect(groups.get("s2")).toEqual([{ itemId: "beer", quantity: 38, unitCost: 55 }]);
        expect(groups.get("")).toEqual([{ itemId: "lemons", quantity: 30, unitCost: 20 }]);
    });
});

describe("stock items from a spreadsheet", () => {
    it("reads columns named in Spanish or English, in the item's unit, and says why a row was left out", () => {
        const read = readStockRows([
            ["Nombre", "Unidad", "Código de barras", "Coste", "Familia", "Mínimo", "Máximo", "Existencias"],
            ["Harina", "kg", "", "0,85", "Almacén", "5", "20", "12,5"],
            ["Botellín", "ud", "8410000000000", "0.55", "Bebidas", "24", "", ""],
            ["", "kg", "", "1", "", "", "", ""],
            ["Arena", "toneladas", "", "1", "", "", "", ""],
            ["harina", "kg", "", "1", "", "", "", ""],
            ["Aceite", "litros", "", "abc", "", "", "", ""]
        ]);
        expect(read.named).toBe(true);
        expect(read.rows).toEqual([
            { name: "Harina", unit: "kg", sku: null, barcode: null, cost: 85, category: "Almacén", low: 5000, par: 20_000, onHand: 12_500 },
            { name: "Botellín", unit: "unit", sku: null, barcode: "8410000000000", cost: 55, category: "Bebidas", low: 24, par: null, onHand: null }
        ]);
        expect(read.skipped).toEqual([
            { line: 4, reason: "name" },
            { line: 5, reason: "unit" },
            { line: 6, reason: "repeated" },
            { line: 7, reason: "cost" }
        ]);
    });

    it("knows the units people write", () => {
        expect(readUnitWord("Kilos")).toBe("kg");
        expect(readUnitWord("uds.")).toBe("unit");
        expect(readUnitWord("")).toBe("unit");
        expect(readUnitWord("Litros")).toBe("l");
        expect(readUnitWord("cajas")).toBeNull();
    });

    it("reads nothing from a sheet with no name column", () => {
        expect(readStockRows([["foo"], ["bar"]])).toEqual({ rows: [], skipped: [], named: false });
    });
});

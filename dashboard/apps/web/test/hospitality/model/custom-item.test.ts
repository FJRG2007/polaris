/**
 * "Varios", an item that is not on the menu: the rates it can be charged at and
 * the shape of the line that carries it.
 */

import { describe, expect, it } from "vitest";
import { customRateBp, customRates, defaultCustomClass } from "@polaris-app/hospitality/src/model/custom-item";
import { addLinesInput } from "@polaris-app/hospitality/src/model/order-schemas";

const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;

describe("the rates of an item typed at the till", () => {
    it("are the venue's own, else its country's, the reduced one first picked", () => {
        expect(customRates({ taxRates: { standard: 700, reduced: 300 }, country: "ES-CN" }).map((r) => r.rateBp)).toEqual([700, 300]);
        expect(defaultCustomClass({ taxRates: null, country: "ES" })).toBe("reduced");
        expect(customRateBp({ taxRates: null, country: "ES" }, "standard")).toBe(2100);
    });

    it("are never guessed", () => {
        expect(customRateBp({ taxRates: { standard: 2100 }, country: "ES" }, "reduced")).toBeNull();
        expect(customRateBp({ taxRates: null, country: "US" }, null)).toBe(0);
        expect(customRateBp({ taxRates: { standard: 2100 } }, null)).toBeNull();
    });
});

describe("the line that carries it", () => {
    const custom = { name: " Tarta de la casa ", taxClass: "reduced" };
    const parse = (line: Record<string, unknown>) => addLinesInput.safeParse({ orderId: uuid(1), lines: [{ id: uuid(2), quantity: 1, ...line }] });

    it("needs a name and a price, and no product", () => {
        const parsed = parse({ custom, price: 450 });
        expect(parsed.success && parsed.data.lines[0]).toMatchObject({ productId: null, custom: { name: "Tarta de la casa", route: "direct" } });
        expect(parse({ custom }).success).toBe(false);
        expect(parse({ custom, price: 0 }).success).toBe(false);
        expect(parse({ custom: { ...custom, name: "  " }, price: 450 }).success).toBe(false);
        expect(parse({ custom, price: 450, productId: uuid(3) }).success).toBe(false);
    });

    it("leaves a product line as it was, and refuses a line that is neither", () => {
        expect(parse({ productId: uuid(3) }).success).toBe(true);
        expect(parse({}).success).toBe(false);
    });
});

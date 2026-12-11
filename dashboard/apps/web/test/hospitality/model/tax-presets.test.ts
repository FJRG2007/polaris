/**
 * Taxes by country: the preset a new venue starts with, the country detected
 * from the time zone or language, the rate a product pays through its class,
 * tax added on top (United States) and cash rounding, all to the exact cent.
 */

import { describe, expect, it } from "vitest";
import { shiftReport } from "@polaris-app/hospitality/src/model/cash";
import { cashSettlement, orderTotals } from "@polaris-app/hospitality/src/model/pricing";
import { detectCountry, effectiveRate, presetFor, readRates, TAX_PRESETS } from "@polaris-app/hospitality/src/model/tax-presets";

describe("hospitality tax presets", () => {
    it("presets Spain with IVA 21/10/4 and the Canaries with IGIC 7/3/0", () => {
        expect(presetFor("ES")).toMatchObject({ currency: "EUR", pricesIncludeTax: true, rates: { standard: 2100, reduced: 1000, superReduced: 400 } });
        expect(presetFor("ES-CN").rates).toEqual({ standard: 700, reduced: 300, zero: 0 });
    });

    it("invents nothing for a country without a sourced table", () => {
        expect(presetFor("ZZ")).toEqual({ currency: "", pricesIncludeTax: true, rates: {}, cashRoundingCents: 0 });
        expect(presetFor("US")).toMatchObject({ currency: "USD", pricesIncludeTax: false, rates: {} });
        expect(presetFor("ES-CE").rates).toEqual({});
    });

    it("every listed rate is a whole basis-point value between 0 and 100 %", () => {
        for (const preset of Object.values(TAX_PRESETS)) {
            for (const bp of Object.values(preset.rates)) expect(Number.isInteger(bp) && bp >= 0 && bp <= 10_000).toBe(true);
            expect([0, 5, 10, 50, 100]).toContain(preset.cashRoundingCents);
        }
    });

    it("detects the country from the time zone first, then the language", () => {
        expect(detectCountry({ timeZone: "Atlantic/Canary", locales: ["es-ES"] })).toBe("ES-CN");
        expect(detectCountry({ timeZone: "Europe/Madrid" })).toBe("ES");
        expect(detectCountry({ timeZone: "Etc/UTC", locales: ["en", "en-US"] })).toBe("US");
        expect(detectCountry({ timeZone: "Etc/UTC", locales: ["es"] })).toBe("");
    });

    it("a product pays its class's rate at the venue, else the rate it was saved with", () => {
        const rates = readRates({ standard: 2100, reduced: 1000, bogus: 5, zero: -1 });
        expect(rates).toEqual({ standard: 2100, reduced: 1000 });
        expect(effectiveRate({ taxClass: "reduced", taxRateBp: 2100 }, rates)).toBe(1000);
        expect(effectiveRate({ taxClass: "superReduced", taxRateBp: 400 }, rates)).toBe(400);
        // A product from before classes keeps exactly its own rate.
        expect(effectiveRate({ taxClass: null, taxRateBp: 1000 }, null)).toBe(1000);
        expect(readRates(null)).toBeNull();
    });
});

describe("hospitality tax added on top", () => {
    const burger = { unitPrice: 1099, quantity: 2, taxRateBp: 825 };
    const soda = { unitPrice: 249, quantity: 3, taxRateBp: 0 };

    it("adds the tax per rate, rounded once per rate, to the exact cent", () => {
        const totals = orderTotals([burger, soda], null, false);
        // 21.98 at 8.25 % = 1.81335 -> 1.81; total 21.98 + 7.47 + 1.81.
        expect(totals.taxes).toEqual([
            { rateBp: 825, base: 2198, amount: 181 },
            { rateBp: 0, base: 747, amount: 0 }
        ]);
        expect(totals.total).toBe(2198 + 747 + 181);
        expect(totals.taxIncluded).toBe(false);
    });

    it("works the tax out after the check's discount, so a discount lowers the tax", () => {
        const totals = orderTotals([burger], { kind: "amount", value: 198, reason: "Late" }, false);
        expect(totals.taxes).toEqual([{ rateBp: 825, base: 2000, amount: 165 }]);
        expect(totals.total).toBe(2165);
    });

    it("tax included stays exactly as before: the total is the sum of the prices", () => {
        const totals = orderTotals([{ unitPrice: 250, quantity: 3, taxRateBp: 1000 }, { unitPrice: 1200, quantity: 1, taxRateBp: 2100 }]);
        expect(totals.total).toBe(1950);
        expect(totals.taxes).toEqual([
            { rateBp: 2100, base: 992, amount: 208 },
            { rateBp: 1000, base: 682, amount: 68 }
        ]);
    });
});

describe("hospitality cash rounding", () => {
    it("rounds to the venue's step and says exactly what it left", () => {
        expect(cashSettlement(1232, 5)).toEqual({ amount: 1230, rounding: 2 });
        expect(cashSettlement(1233, 5)).toEqual({ amount: 1235, rounding: -2 });
        expect(cashSettlement(1225, 50)).toEqual({ amount: 1250, rounding: -25 });
        expect(cashSettlement(1249, 100)).toEqual({ amount: 1200, rounding: 49 });
        expect(cashSettlement(1232, 0)).toEqual({ amount: 1232, rounding: 0 });
        // Less than half a step is asked for as it is: a payment is never of nothing.
        expect(cashSettlement(2, 5)).toEqual({ amount: 2, rounding: 0 });
    });

    it("amount + rounding is always the rest, for every amount", () => {
        for (const step of [5, 10, 50, 100]) {
            for (let left = 1; left < 3000; left += 7) {
                const { amount, rounding } = cashSettlement(left, step);
                expect(amount + rounding).toBe(left);
                expect(Math.abs(rounding)).toBeLessThanOrEqual(step / 2);
            }
        }
    });

    it("the Z report sums each ticket's own tax rows and shows the rounding apart", () => {
        const report = shiftReport({
            float: 0,
            payments: [{ method: "cash", amount: 1230, tip: 0, rounding: 2 }],
            moves: [],
            orders: [
                { status: "paid", total: 1232, covers: 1, discounts: 0, lines: [{ name: "A", quantity: 1, total: 1138, taxRateBp: 825 }], taxes: [{ rateBp: 825, base: 1138, amount: 94 }] }
            ]
        });
        expect(report.taxes).toEqual([{ rateBp: 825, base: 1138, amount: 94 }]);
        expect(report.rounding).toBe(2);
        expect(report.sales).toBe(report.byMethod.reduce((s, m) => s + m.amount, 0) + report.rounding);
        expect(report.expected).toBe(1230);
    });
});

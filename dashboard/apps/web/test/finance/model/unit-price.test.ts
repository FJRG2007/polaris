/**
 * Supplier unit prices: reading what a line bought, keeping VAT, discounts,
 * deposits and shipping out of the price, and alerting only on a confident
 * match.
 */

import { describe, expect, it } from "vitest";
import {
    articleKey,
    assessPrice,
    baseUnitPriceMilli,
    identifySupplier,
    matchArticle,
    measureLine,
    netGoodsCents,
    parsePack,
    supplierKey,
    taxIdKey
} from "@polaris-app/finance/src/model/unit-price";

const line = (quantity: number, unit: string | null, packSize: string | null, description = "") => ({ quantity, unit, packSize, description });

describe("what a line bought", () => {
    it("reads packs and sizes into kg, l or units", () => {
        expect(parsePack("24 x 33 cl")).toEqual({ count: 24, size: 0.33, unit: "l" });
        expect(parsePack("6x1,5l")).toEqual({ count: 6, size: 1.5, unit: "l" });
        expect(parsePack("Harina 5 kg")).toEqual({ count: 1, size: 5, unit: "kg" });
        expect(parsePack("500 g")?.size).toBeCloseTo(0.5);
        expect(parsePack("Agua 33cl y 50cl")).toBeNull();
        expect(parsePack("Tomate pera")).toBeNull();
    });

    it("measures a line by its unit, its pack size or its description", () => {
        expect(measureLine(line(2.5, "kg", null))).toEqual({ unit: "kg", amount: 2.5, certain: true });
        expect(measureLine(line(750, "g", null)).amount).toBeCloseTo(0.75);
        const cases = measureLine(line(2, "caja", "24 x 33 cl"));
        expect(cases.unit).toBe("l");
        expect(cases.amount).toBeCloseTo(15.84);
        expect(cases.certain).toBe(true);
        expect(measureLine(line(3, "ud", null, "Cerveza 1 l")).amount).toBe(3);
        expect(measureLine(line(3, null, null, "Cerveza botella 1 l"))).toEqual({ unit: "l", amount: 3, certain: true });
        expect(measureLine(line(4, "ud", null, "Limones"))).toEqual({ unit: "unit", amount: 4, certain: true });
        expect(measureLine(line(1, "caja", null, "Limones"))).toEqual({ unit: "unit", amount: 1, certain: false });
        expect(measureLine(line(1, "caja", "a lot", "Limones")).certain).toBe(false);
    });
});

describe("the price compared", () => {
    it("keeps VAT, discounts, deposits and shipping apart", () => {
        const parts = { lineCents: 12_100, discountCents: 1_210, vatBps: 2100, includesVat: true, depositCents: 500, shippingCents: 900 };
        expect(netGoodsCents(parts)).toBe(9_000);
        expect(netGoodsCents({ ...parts, includesVat: false })).toBe(10_890);
        expect(netGoodsCents({ ...parts, discountCents: 99_999 })).toBe(0);
    });

    it("prices per base unit, in thousandths of a cent", () => {
        expect(baseUnitPriceMilli(1584, { unit: "l", amount: 15.84, certain: true })).toBe(100_000);
        expect(baseUnitPriceMilli(100, { unit: "kg", amount: 0, certain: true })).toBeNull();
    });

    it("alerts only on a confident match above the threshold", () => {
        const measured = { unit: "kg" as const, amount: 1, certain: true };
        const base = { supplier: "confident" as const, article: "confident" as const, measured, thresholdBps: 500 };
        expect(assessPrice({ ...base, currentMilli: 1000, previous: null }).status).toBe("first");
        expect(assessPrice({ ...base, currentMilli: 1060, previous: { unit: "kg", milli: 1000 } })).toEqual({ status: "alert", changeBps: 600, reason: null });
        expect(assessPrice({ ...base, currentMilli: 1050, previous: { unit: "kg", milli: 1000 } }).status).toBe("ok");
        expect(assessPrice({ ...base, currentMilli: 800, previous: { unit: "kg", milli: 1000 } }).status).toBe("ok");
        expect(assessPrice({ ...base, supplier: "review", currentMilli: 2000, previous: { unit: "kg", milli: 1000 } })).toMatchObject({ status: "review", reason: "supplier" });
        expect(assessPrice({ ...base, article: "review", currentMilli: 2000, previous: { unit: "kg", milli: 1000 } })).toMatchObject({ status: "review", reason: "article" });
        expect(assessPrice({ ...base, currentMilli: 2000, previous: { unit: "l", milli: 1000 } })).toMatchObject({ status: "review", reason: "unit" });
        expect(assessPrice({ ...base, measured: { ...measured, certain: false }, currentMilli: 2000, previous: { unit: "kg", milli: 1000 } })).toMatchObject({ status: "review", reason: "measure" });
    });
});

describe("who sold it", () => {
    it("compares tax ids without separators or the EU prefix", () => {
        expect(taxIdKey("ES B-12.345.678")).toBe("B12345678");
        expect(taxIdKey("b12345678")).toBe("B12345678");
        expect(taxIdKey("DE123456789")).toBe("123456789");
        expect(taxIdKey("ES1")).toBe("ES1");
    });

    it("compares names without legal forms or punctuation", () => {
        expect(supplierKey("Distribuciones Pérez, S.L.")).toBe("DISTRIBUCIONES PEREZ");
        expect(supplierKey("DISTRIBUCIONES PEREZ SL")).toBe("DISTRIBUCIONES PEREZ");
        expect(supplierKey("Makro")).toBe("MAKRO");
    });

    it("decides by tax id first, then by a known name", () => {
        const candidates = [
            { id: "a", name: "Distribuciones Pérez", taxId: "B12345678", aliases: ["DIST PEREZ"] },
            { id: "b", name: "Bebidas Norte", taxId: "", aliases: [] },
            { id: "c", name: "Bebidas Sur", taxId: "", aliases: ["Bebidas Norte S.A."] }
        ];
        expect(identifySupplier({ taxId: "ESB12345678", name: "Anything" }, candidates)).toEqual({ id: "a", by: "taxId", level: "confident" });
        expect(identifySupplier({ taxId: "", name: "Dist. Perez" }, candidates)).toEqual({ id: "a", by: "alias", level: "confident" });
        expect(identifySupplier({ taxId: "A99999999", name: "Distribuciones Perez SL" }, candidates).level).toBe("review");
        expect(identifySupplier({ taxId: "", name: "Bebidas Norte" }, candidates).level).toBe("review");
        expect(identifySupplier({ taxId: "", name: "Nuevo" }, candidates)).toEqual({ id: null, by: null, level: "none" });
    });
});

describe("what was bought", () => {
    const articles = [
        { id: "beer", key: articleKey("Cerveza Estrella lata 33cl"), code: "E33" },
        { id: "water", key: articleKey("Agua mineral 1,5 l"), code: "" },
        { id: "water2", key: articleKey("Agua mineral con gas"), code: "" }
    ];

    it("strips sizes from an article's name", () => {
        expect(articleKey("Cerveza Estrella lata 24x33cl")).toBe("cerveza estrella lata");
        expect(articleKey("AGUA MINERAL 1,5L")).toBe("agua mineral");
    });

    it("matches by code, then by name, and only guesses on a close name", () => {
        expect(matchArticle({ code: "e33", description: "Whatever" }, articles)).toEqual({ id: "beer", level: "confident" });
        expect(matchArticle({ code: "", description: "Cerveza Estrella lata 33 cl" }, articles)).toEqual({ id: "beer", level: "confident" });
        expect(matchArticle({ code: "X1", description: "Cerveza Estrella lata" }, articles)).toEqual({ id: "beer", level: "review" });
        expect(matchArticle({ code: "", description: "Cerveza Estrella lata sin" }, articles)).toEqual({ id: "beer", level: "review" });
        expect(matchArticle({ code: "", description: "Agua mineral" }, articles)).toEqual({ id: "water", level: "confident" });
        expect(matchArticle({ code: "", description: "Agua con gas mineral grande" }, articles).level).not.toBe("confident");
        expect(matchArticle({ code: "", description: "Aceite de oliva" }, articles)).toEqual({ id: null, level: "none" });
    });
});

import { describe, expect, it } from "vitest";
import * as reader from "../../src/document-reader/index.js";

describe("amounts as printed", () => {
    it.each([
        ["1.234,56", 1234.56],
        ["1,234.56", 1234.56],
        ["12,50 €", 12.5],
        ["12.5", 12.5],
        ["1.234", 1234],
        ["1.234.567", 1234567],
        ["1,234,567", 1234567],
        ["0,38", 0.38],
        ["-3,20", -3.2],
        ["3,20-", -3.2],
        ["(15,00)", -15],
        ["EUR 4.15", 4.15]
    ])("reads %s as %d", (text, value) => {
        expect(reader.parseAmount(text)).toBe(value);
    });

    it("finds nothing in text without a digit", () => {
        expect(reader.parseAmount("gratis")).toBeNull();
    });
});

describe("dates as printed", () => {
    it("reads a numeric date day-first", () => {
        expect(reader.parseDate("03/04/2026")).toBe("2026-04-03");
        expect(reader.parseDate("15-01-2026")).toBe("2026-01-15");
        expect(reader.parseDate("03.04.26")).toBe("2026-04-03");
    });

    it("lets a day above 12 settle the order", () => {
        expect(reader.parseDate("04/23/2026")).toBe("2026-04-23");
        expect(reader.parseDate("03/04/2026", "month-first")).toBe("2026-03-04");
    });

    it("reads month names in Spanish and English", () => {
        expect(reader.parseDate("3 de abril de 2026")).toBe("2026-04-03");
        expect(reader.parseDate("12 sept. 2026")).toBe("2026-09-12");
        expect(reader.parseDate("April 3, 2026")).toBe("2026-04-03");
        expect(reader.parseDate("1 de agosto de 2026")).toBe("2026-08-01");
    });

    it("refuses a day that does not exist", () => {
        expect(reader.parseDate("30/02/2026")).toBeUndefined();
        expect(reader.parseDate("2026-13-01")).toBeUndefined();
    });
});

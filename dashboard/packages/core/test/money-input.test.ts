import { describe, expect, it } from "vitest";
import { decimalSeparatorAt, parseMoneyInput } from "../src/money-input.js";

describe("a typed amount", () => {
    it.each([
        ["10,00€", 1000],
        ["10.00€", 1000],
        ["10€", 1000],
        ["10 €", 1000],
        ["€10", 1000],
        ["€ 10,5", 1050],
        ["$10", 1000],
        ["10 EUR", 1000],
        ["1.234,50", 123_450],
        ["1,234.50", 123_450],
        ["1 234,50", 123_450],
        ["1.234", 123_400],
        ["1,234", 123_400],
        ["123.456", 12_345_600],
        ["  12.5  ", 1250],
        ["0,99", 99]
    ])("reads %s as %i cents", (raw, cents) => {
        expect(parseMoneyInput(raw)).toBe(cents);
    });

    it.each(["", "   ", "€", "10x", "abc", "-5", "€10€", "10 5", "1.2.3,4", "12,3456", "1,234.5.6", "1.234.50", "1,23,456", ".50", "10..00"])(
        "refuses %j instead of guessing",
        (raw) => {
            expect(parseMoneyInput(raw)).toBeNull();
        }
    );

    it("refuses an amount above the ceiling", () => {
        expect(parseMoneyInput("1.000.000")).toBe(100_000_000);
        expect(parseMoneyInput("1.000.000,01")).toBeNull();
        expect(parseMoneyInput("50,00", 20)).toBeNull();
    });
});

describe("the decimal separator", () => {
    it("is the last separator followed by one or two digits", () => {
        expect(decimalSeparatorAt("1.234,50")).toBe(5);
        expect(decimalSeparatorAt("12,5")).toBe(2);
        expect(decimalSeparatorAt("1.234")).toBe(-1);
        expect(decimalSeparatorAt("1234")).toBe(-1);
    });
});

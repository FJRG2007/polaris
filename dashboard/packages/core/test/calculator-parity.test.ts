/**
 * Polaris search's calculator against Raycast's (manual.raycast.com/calculator)
 * and Soulver's (documentation.soulver.app) examples: percentages in words,
 * units, currencies with rates, number bases, times and dates.
 */
import { describe, expect, it } from "vitest";
import { convertCurrency, parseCurrencyRates, parseRateFeed } from "../src/calculator-rates.js";
import { calculate, calculation, calculationCopy, formatCalculation, type CalculatorContext } from "../src/calculate.js";

/** Fixture rates, as the feed would hand them: 1 EUR buys this much. */
const RATES = { base: "EUR", date: "2026-11-27", rates: { EUR: 1, USD: 1.1, GBP: 0.85, JPY: 160, BTC: 0.00002 } };
/** Sunday 29 November 2026, 12:00 UTC - 13:00 in Madrid. */
const NOW = Date.UTC(2026, 10, 29, 12, 0);
const MADRID: CalculatorContext = { now: NOW, timeZone: "Europe/Madrid", locale: "en-GB" };
/** The same reader with the interface in Spanish, whose words are read on top of English. */
const MADRID_ES: CalculatorContext = { ...MADRID, locale: "es-ES" };

describe("percentages in words", () => {
    it.each([
        ["52% of 900", 468],
        ["20% off 80", 64],
        ["10% on 200", 220],
        ["10% off 200", 180],
        ["20 percent of 50", 10],
        ["20 is 10% of what", 200],
        ["180 is 10% off what", 200],
        ["220 is 10% on what", 200]
    ])("%s = %d", (input, expected) => {
        expect(calculate(input)).toBe(expected);
    });

    it.each([
        ["20 is what % of 200", 10],
        ["20 as a % of 200", 10],
        ["20 as % of 200", 10],
        ["1/8 is what %", 12.5],
        ["0.35 as %", 35],
        ["20/200 as %", 10],
        ["50 to 75 is what %", 50],
        ["40 to 90 as %", 125],
        ["180 is what % off 200", 10],
        ["180 is what % on 150", 20],
        ["750 m as % of 3 km", 25]
    ])("%s = %d%%", (input, expected) => {
        expect(calculation(input)).toEqual({ value: expected, currency: null, unit: "%" });
    });

    it("shows a percentage in the reader's locale", () => {
        expect(formatCalculation(calculation("1/8 is what %")!, "en-US")).toBe("12.5%");
        expect(formatCalculation(calculation("1/8 is what %")!, "es-ES").replace(/\s/g, " ")).toBe("12,5 %");
        expect(calculationCopy(calculation("1/8 is what %")!)).toBe("12.5%");
    });
});

describe("math", () => {
    it.each([
        ["square root of 625", 25],
        ["cube root of 27", 3],
        ["2 power 10", 1024],
        ["round(123.456, -1)", 120],
        ["round(2.345, 2)", 2.35],
        ["min(3, 5)", 3],
        ["max(3, 5, 9)", 9],
        ["gcd(48, 18)", 6],
        ["lcm(4, 6)", 12],
        ["log2(8)", 3],
        ["acos(1)", 0],
        ["sinh(0)", 0],
        ["2 tau", Number((4 * Math.PI).toPrecision(10))],
        ["10 mod 3", 1],
        ["3 plus 4 times 2", 11],
        ["fact(5)", 120]
    ])("%s = %d", (input, expected) => {
        expect(calculate(input)).toBe(expected);
    });

    it("reads thousands separators that are not in doubt, and leaves the rest alone", () => {
        expect(calculate("1,234.5 * 2")).toBe(2469);
        expect(calculate("1.234,5 * 2")).toBe(2469);
        expect(calculate("1,234,567 + 1")).toBe(1234568);
        expect(calculate("1,000 + 1", { locale: "en-US" })).toBeNull();
        expect(calculate("1,000 + 1", { locale: "es-ES" })).toBeNull();
        expect(calculate("1.234.567 + 1", { locale: "es-ES" })).toBe(1234568);
        expect(calculate("1,5 + 1.5", { locale: "es-ES" })).toBe(3);
        expect(calculate("1,000 + 1")).toBeNull();
        expect(calculate("1.234.567 + 1")).toBeNull();
    });
});

describe("number bases", () => {
    it.each([
        ["255 in hex", "0xFF"],
        ["10 in binary", "0b1010"],
        ["8 to octal", "0o10"],
        ["255 to base 7", "513"],
        ["0xff + 1", "0x100"],
        ["0b1010 * 2", "0b10100"]
    ])("%s is %s", (input, shown) => {
        expect(formatCalculation(calculation(input)!)).toBe(shown);
    });

    it("writes a based number back in decimal when asked", () => {
        expect(calculation("0xff in decimal")).toEqual({ value: 255, currency: null });
        expect(calculation("0xff")).toBeNull();
        expect(calculation("2.5 in hex")).toBeNull();
    });
});

describe("units", () => {
    it.each([
        ["10 ft in m", 3.048, "m"],
        ["5 km to mi", 3.106855961, "mi"],
        ["5 in cm", 12.7, "cm"],
        ["10 in in cm", 25.4, "cm"],
        ["100 f in c", 37.77777778, "°C"],
        ["0 c to k", 273.15, "K"],
        ["100 km/h in mph", 62.13711922, "mph"],
        ["1 gib to mb", 1073.741824, "MB"],
        ["2 h in min", 120, "min"],
        ["1 fortnight in days", 14, "d"],
        ["3 kg in lb", 6.613867866, "lb"],
        ["1 gallon in liters", 3.785411784, "l"],
        ["1 acre in m2", 4046.856422, "m²"],
        ["2 sq ft in sq m", 0.18580608, "m²"],
        ["1 m + 20 cm", 1.2, "m"],
        ["5 km + 3", 8, "km"],
        ["5 km * 2", 10, "km"],
        ["round(5.44 km, 1)", 5.4, "km"],
        ["5 km en millas", 3.106855961, "mi"]
    ])("%s = %d %s", (input, value, unit) => {
        const { source: _source, ...answer } = calculation(input)!;
        expect(answer).toEqual({ value, currency: null, unit });
    });

    it("says what a conversion started from, and only a conversion", () => {
        expect(calculation("5 km to mi")?.source).toEqual({ value: 5, currency: null, unit: "km" });
        expect(calculation("100 f in c")?.source).toEqual({ value: 100, currency: null, unit: "°F" });
        expect(calculation("5 km + 3")?.source).toBeUndefined();
        expect(calculation("2 * 3")?.source).toBeUndefined();
    });

    it("works out a ratio of one kind of thing as a plain number", () => {
        expect(calculate("3 km / 500 m")).toBe(6);
    });

    it.each(["5 km to kg", "5 parsecs to m", "5 km * 2 km", "5 to cm", "2 ^ 3 km", "5 km", "5 m + 2 kg", "the 5 things to do", "5 in"])(
        "leaves %j alone",
        (input) => {
            expect(calculation(input)).toBeNull();
        }
    );

    it("shows a unit in the reader's language", () => {
        expect(formatCalculation(calculation("5 km to mi")!, "en-US")).toBe("3.106855961 mi");
        expect(formatCalculation(calculation("1 fortnight in days")!, "es-ES")).toBe("14 días");
        expect(formatCalculation(calculation("1 acre in m2")!, "en-US")).toBe("4,046.856422 m²");
        expect(calculationCopy(calculation("5 km to mi")!)).toBe("3.106855961 mi");
    });
});

describe("currencies", () => {
    const context: CalculatorContext = { rates: RATES };

    it.each([
        ["100 usd in gbp", 77.27272727, "GBP"],
        ["100 eur to usd", 110, "USD"],
        ["€50 in $", 55, "USD"],
        ["10 dollars in euros", 9.090909091, "EUR"],
        ["1 btc in eur", 50000, "EUR"],
        ["1000 yen to eur", 6.25, "EUR"],
        ["10 usd + 5 eur", 15.5, "USD"],
        ["100 in usd", 100, "USD"]
    ])("%s = %d %s", (input, value, currency) => {
        const result = calculation(input, context)!;
        expect(result.value).toBe(value);
        expect(result.currency).toBe(currency);
    });

    it("says the date of the rates used", () => {
        expect(calculation("100 eur to usd", context)?.ratesDate).toBe("2026-11-27");
        expect(calculation("539€ + 21%", context)).toEqual({ value: 652.19, currency: "EUR" });
    });

    it("says the rate is missing rather than giving a wrong number", () => {
        const missing = calculation("100 usd in gbp");
        expect(missing).toEqual({ value: 0, currency: "GBP", unavailable: "rates", from: "USD" });
        expect(calculate("100 usd in gbp")).toBeNull();
        expect(formatCalculation(missing!)).toBe("USD -> GBP");
        expect(calculationCopy(missing!)).toBe("");
        expect(calculation("100 usd in xmr", context)).toMatchObject({ unavailable: "rates" });
        // A sum that mixes two currencies without a rate is still no answer.
        expect(calculation("539€ + $10")).toBeNull();
    });

    it("keeps crypto to its own decimals", () => {
        const result = calculation("100 eur in btc", context)!;
        expect(result).toMatchObject({ value: 0.002, currency: "BTC" });
        expect(formatCalculation(result, "en-US")).toBe("0.002 BTC");
        expect(calculationCopy(result)).toBe("0.002");
    });

    it("checks the rate feed before using it", () => {
        expect(parseRateFeed([{ date: "2026-11-27", base: "EUR", quote: "USD", rate: 1.1 }])).toEqual({
            base: "EUR",
            date: "2026-11-27",
            rates: { EUR: 1, USD: 1.1 }
        });
        expect(parseRateFeed({ rates: {} })).toBeNull();
        expect(parseRateFeed([{ date: "2026-11-27", base: "EUR", quote: "USD", rate: -1 }])).toBeNull();
        expect(parseRateFeed([{ date: "x", base: "EUR", quote: "USD", rate: 1 }])).toBeNull();
        expect(parseCurrencyRates(RATES)).toEqual(RATES);
        expect(parseCurrencyRates({ base: "EUR", date: "2026-11-27", rates: { usd: "1" } })).toBeNull();
        expect(convertCurrency(10, "USD", "USD", null)).toBe(10);
        expect(convertCurrency(10, "USD", "GBP", null)).toBeNull();
    });
});

describe("times and dates", () => {
    const shown = (input: string, locale = "en-GB", context = MADRID): string | null => {
        const result = calculation(input, context);
        return result ? formatCalculation(result, locale) : null;
    };

    it("tells the time in a place", () => {
        expect(calculation("time in tokyo", MADRID)).toEqual({
            value: NOW,
            currency: null,
            time: { at: NOW, timeZone: "Asia/Tokyo", show: "time" }
        });
        expect(shown("time in tokyo")).toBe("Sun 21:00");
        expect(shown("hora en nueva york", "en-GB", MADRID_ES)).toBe("Sun 07:00");
        expect(shown("time in São Paulo")).toBe("Sun 09:00");
        expect(shown("london time")).toBe("Sun 12:00");
        expect(shown("time in Europe/Paris")).toBe("Sun 13:00");
    });

    it("moves a clock from one place to another", () => {
        expect(shown("5pm london in madrid")).toBe("Sun 18:00");
        expect(shown("5pm ldn in sf")).toBe("Sun 09:00");
        expect(shown("17:00 in tokyo")).toBe("Mon 01:00");
        expect(shown("9:30 am new york to london")).toBe("Sun 14:30");
    });

    it("works out the difference between two places", () => {
        expect(calculation("time diff tokyo", MADRID)).toEqual({ value: 8, currency: null, unit: "h" });
        expect(calculation("diff new york", MADRID)).toEqual({ value: -6, currency: null, unit: "h" });
        expect(calculation("time difference london and tokyo", MADRID)).toEqual({ value: 9, currency: null, unit: "h" });
    });

    it("counts days until and since a date", () => {
        expect(calculation("days until 25 dec", MADRID)).toEqual({ value: 26, currency: null, unit: "d" });
        expect(calculation("days until christmas", MADRID)).toEqual({ value: 26, currency: null, unit: "d" });
        expect(calculation("días hasta 25 de diciembre", MADRID_ES)).toEqual({ value: 26, currency: null, unit: "d" });
        expect(calculation("days until 1 jan", MADRID)).toEqual({ value: 33, currency: null, unit: "d" });
        expect(calculation("days since 1 nov", MADRID)).toEqual({ value: 28, currency: null, unit: "d" });
        expect(calculation("days until 2027-01-01", MADRID)).toEqual({ value: 33, currency: null, unit: "d" });
        expect(calculation("weeks until 27 dec", MADRID)).toEqual({ value: 4, currency: null, unit: "wk" });
        expect(calculation("days between 1 jan 2026 and 1 mar 2026", MADRID)).toEqual({ value: 59, currency: null, unit: "d" });
        expect(shown("days until 25 dec", "es-ES")).toBe("26 días");
    });

    it("adds to and takes from a date", () => {
        expect(shown("today + 3 weeks")).toBe("Sun, 20 Dec 2026");
        expect(shown("tomorrow + 1 day")).toBe("Tue, 1 Dec 2026");
        expect(shown("25 dec - 10 days")).toBe("Tue, 15 Dec 2026");
        expect(shown("2026-01-31 + 1 month")).toBe("Sat, 28 Feb 2026");
        expect(shown("hoy + 2 semanas", "en-GB", MADRID_ES)).toBe("Sun, 13 Dec 2026");
        expect(shown("in 3 weeks")).toBe("Sun, 20 Dec 2026");
        expect(shown("3 days ago")).toBe("Thu, 26 Nov 2026");
        expect(shown("time in 4 hours")).toBe("Sun, 29 Nov 2026, 17:00");
        expect(shown("now + 90 min")).toBe("Sun, 29 Nov 2026, 14:30");
        expect(shown("3:45pm + 30 minutes")).toBe("Sun 16:15");
        expect(shown("25/12 + 1 day")).toBe("Sat, 26 Dec 2026");
    });

    it("reads a day and month in the order the locale writes them", () => {
        const us: CalculatorContext = { ...MADRID, locale: "en-US" };
        expect(formatCalculation(calculation("12/25 + 1 day", us)!, "en-GB")).toBe("Sat, 26 Dec 2026");
    });

    it("answers no time question without the moment, and leaves look-ups alone", () => {
        expect(calculation("time in tokyo")).toBeNull();
        expect(calculation("days until 25 dec")).toBeNull();
        for (const input of ["2026-11-24", "10/13/2024", "time in narnia", "diff tool", "deploy time", "555-1234", "10 - 4"]) {
            expect(calculation(input, MADRID)?.time).toBeUndefined();
        }
        expect(calculate("10 - 4", MADRID)).toBe(6);
        expect(calculation("2026-11-24", MADRID)).toBeNull();
    });
});

describe("fractions", () => {
    it.each([
        ["1.75 as fraction", "7/4"],
        ["0.125 as a fraction", "1/8"],
        ["-0.5 in fractions", "-1/2"],
        ["1/3 + 1/6 as fraction", "1/2"],
        ["4 as fraction", "4"],
        ["pi as a fraction", "103993/33102"]
    ])("%s is %s", (input, shown) => {
        const result = calculation(input)!;
        expect(formatCalculation(result)).toBe(shown);
        expect(calculationCopy(result)).toBe(shown);
    });

    it("keeps the value, and does not write a measure or a percentage as one", () => {
        expect(calculation("1.75 as fraction")).toEqual({ value: 1.75, currency: null, fraction: [7, 4] });
        expect(calculation("5 km as fraction")).toBeNull();
        expect(calculation("20% as fraction")).toBeNull();
        expect(calculation("fraction")).toBeNull();
    });
});

describe("rounding in words", () => {
    it.each([
        ["3.14159 to nearest hundredth", "3.14"],
        ["3.14159 to the nearest tenth", "3.1"],
        ["1.005 to nearest hundredth", "1.01"],
        ["1234 rounded to the nearest hundred", "1,200"],
        ["17 to nearest 5", "15"],
        ["2.5 to nearest whole number", "3"],
        ["-2.5 to nearest integer", "-3"],
        ["pi to 3 decimals", "3.142"],
        ["2/3 to 2 decimal places", "0.67"],
        ["10 ft in m to nearest tenth", "3 m"],
        ["11 ft in m to nearest tenth", "3.4 m"]
    ])("%s is %s", (input, shown) => {
        expect(formatCalculation(calculation(input)!, "en-US")).toBe(shown);
    });

    it("keeps money and its currency, and refuses what is not a rounding", () => {
        expect(calculation("100 usd in gbp to nearest whole number", { rates: RATES })).toMatchObject({ value: 77, currency: "GBP" });
        expect(calculation("50 to 75 is what %")).toMatchObject({ value: 50, unit: "%" });
        expect(calculation("3.14 to nearest banana")).toBeNull();
        expect(calculation("to nearest tenth")).toBeNull();
    });
});

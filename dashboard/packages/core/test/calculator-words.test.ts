/**
 * The calculator's words come from each language's `calculator.json`, never
 * from the parser: every pattern answers in English and in the reader's
 * language, English is read in every locale, a language the reader does not
 * read is not, and an app can add words of its own. The guards at the end fail
 * when the parser asks for a role a locale file has no words for, or when a
 * word that belongs in a locale file is written into the parser.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LOCALE_INFO, LOCALES } from "../src/i18n/locales.js";
import { unitById } from "../src/calculator-units.js";
import { afterEach, describe, expect, it } from "vitest";
import { calculationWords } from "../src/calculation-card.js";
import { calculate, calculation, formatCalculation, type CalculatorContext } from "../src/calculate.js";
import {
    CALCULATOR_KEYWORDS,
    CALCULATOR_OPERATORS,
    CALCULATOR_WORDS,
    TIME_KEYWORDS,
    calculatorLocales,
    calculatorVocabulary,
    calculatorWordsSchema,
    registerCalculatorWords,
    unregisterCalculatorWords
} from "../src/calculator-words.js";

/** Fixture rates: 1 EUR buys this much. */
const RATES = { base: "EUR", date: "2026-11-27", rates: { EUR: 1, USD: 1.1, GBP: 0.85 } };
/** Sunday 29 November 2026, 12:00 UTC - 13:00 in Madrid. */
const NOW = Date.UTC(2026, 10, 29, 12, 0);
const EN: CalculatorContext = { locale: "en-US", now: NOW, timeZone: "Europe/Madrid", rates: RATES };
const ES: CalculatorContext = { locale: "es-ES", now: NOW, timeZone: "Europe/Madrid", rates: RATES };

const value = (input: string, context: CalculatorContext) => calculation(input, context)?.value ?? null;
const day = (input: string, context: CalculatorContext): string | null => {
    const result = calculation(input, context);
    return result?.time ? formatCalculation(result, "en-GB") : null;
};

describe("every pattern, in English and in Spanish", () => {
    // [English, Spanish, answer]: each Spanish one with the interface in Spanish.
    it.each([
        ["50% of 100", "50% de 100", 50],
        ["20% off 80", "20% de descuento sobre 80", 64],
        ["10% on 200", "10% de recargo sobre 200", 220],
        ["50 percent of 100", "50 por ciento de 100", 50],
        ["2 plus 3", "2 más 3", 5],
        ["10 minus 4", "10 menos 4", 6],
        ["6 times 7", "6 por 7", 42],
        ["10 divided by 4", "10 entre 4", 2.5],
        ["10 mod 3", "10 módulo 3", 1],
        ["2 to the power of 10", "2 elevado a 10", 1024],
        ["square root of 81", "raíz cuadrada de 81", 9],
        ["cube root of 27", "raíz cúbica de 27", 3],
        ["20 is what % of 200", "20 es qué % de 200", 10],
        ["20 as a % of 200", "20 como % de 200", 10],
        ["50 to 75 is what %", "50 a 75 es qué %", 50],
        ["0.35 as %", "0,35 como %", 35],
        ["20 is 10% of what", "20 es 10% de qué", 200],
        ["3.14159 to nearest hundredth", "3,14159 redondeado a la centésima más cercana", 3.14],
        ["1234 rounded to the nearest hundred", "1234 redondeado a la centena", 1200],
        ["2.71828 to 2 decimals", "2,71828 a 2 decimales", 2.72],
        ["10 km in miles", "10 km en millas", 6.213711922],
        ["5 kilometers to meters", "5 kilómetros a metros", 5000],
        ["2 square meters in cm2", "2 metros cuadrados en cm2", 20000],
        ["5 usd to eur", "5 usd a eur", 4.545454545],
        ["10 dollars in euros", "10 dólares en euros", 9.090909091],
        ["2 sterling in eur", "2 libras esterlinas en eur", 2.352941176]
    ])("%s / %s", (english, spanish, answer) => {
        expect(value(english, EN)).toBe(answer);
        expect(value(english, ES)).toBe(answer);
        expect(value(spanish, ES)).toBe(answer);
    });

    it("writes a number in another base, and a fraction", () => {
        expect(calculation("255 in hex", EN)).toMatchObject({ value: 255, base: 16 });
        expect(calculation("10 en binario", ES)).toMatchObject({ value: 10, base: 2 });
        expect(calculation("0.75 as a fraction", EN)).toMatchObject({ fraction: [3, 4] });
        expect(calculation("0,75 como fracción", ES)).toMatchObject({ fraction: [3, 4] });
        expect(calculation("0,75 en fraccion", ES)).toMatchObject({ fraction: [3, 4] });
    });

    it("tells the time in a place, and between places", () => {
        expect(calculation("time in tokyo", EN)?.time?.timeZone).toBe("Asia/Tokyo");
        expect(calculation("hora en Tokio", ES)?.time?.timeZone).toBe("Asia/Tokyo");
        expect(calculation("qué hora es en nueva york", ES)?.time?.timeZone).toBe("America/New_York");
        expect(calculation("que hora es en londres", ES)?.time?.timeZone).toBe("Europe/London");
        expect(calculation("time in tokyo", ES)?.time?.timeZone).toBe("Asia/Tokyo");
        expect(calculation("time diff tokyo", EN)).toMatchObject({ value: 8, unit: "h" });
        expect(calculation("diferencia horaria con tokio", ES)).toMatchObject({ value: 8, unit: "h" });
        expect(day("17:00 en tokio", ES)).toBe("Mon 01:00");
    });

    it("names a day relative to today", () => {
        // Sunday 29 November 2026.
        expect(day("tomorrow", EN)).toBe("Mon, 30 Nov 2026");
        expect(day("mañana", ES)).toBe("Mon, 30 Nov 2026");
        expect(day("manana", ES)).toBe("Mon, 30 Nov 2026");
        expect(day("yesterday", EN)).toBe("Sat, 28 Nov 2026");
        expect(day("ayer", ES)).toBe("Sat, 28 Nov 2026");
        expect(day("pasado mañana", ES)).toBe("Tue, 1 Dec 2026");
        expect(day("day after tomorrow", EN)).toBe("Tue, 1 Dec 2026");
        expect(day("anteayer", ES)).toBe("Fri, 27 Nov 2026");
        expect(day("today", EN)).toBe("Sun, 29 Nov 2026");
        expect(day("hoy", ES)).toBe("Sun, 29 Nov 2026");
    });

    it("names a weekday: next, last and this", () => {
        expect(day("next friday", EN)).toBe("Fri, 4 Dec 2026");
        expect(day("el viernes que viene", ES)).toBe("Fri, 4 Dec 2026");
        expect(day("el próximo viernes", ES)).toBe("Fri, 4 Dec 2026");
        expect(day("proximo viernes", ES)).toBe("Fri, 4 Dec 2026");
        expect(day("next sunday", EN)).toBe("Sun, 6 Dec 2026");
        expect(day("this sunday", EN)).toBe("Sun, 29 Nov 2026");
        expect(day("este domingo", ES)).toBe("Sun, 29 Nov 2026");
        expect(day("last monday", EN)).toBe("Mon, 23 Nov 2026");
        expect(day("el lunes pasado", ES)).toBe("Mon, 23 Nov 2026");
        expect(day("next friday + 1 day", EN)).toBe("Sat, 5 Dec 2026");
        expect(day("el viernes que viene + 1 día", ES)).toBe("Sat, 5 Dec 2026");
        expect(calculation("days until next friday", EN)).toMatchObject({ value: 5, unit: "d" });
        expect(calculation("días hasta el viernes que viene", ES)).toMatchObject({ value: 5, unit: "d" });
    });

    it("counts and moves dates", () => {
        expect(calculation("days until christmas", EN)).toMatchObject({ value: 26, unit: "d" });
        expect(calculation("días hasta navidad", ES)).toMatchObject({ value: 26, unit: "d" });
        expect(calculation("días hasta el 25 de diciembre", ES)).toMatchObject({ value: 26, unit: "d" });
        expect(calculation("días hasta 25 de diciembre", ES)).toMatchObject({ value: 26, unit: "d" });
        expect(calculation("days until 25th of december", EN)).toMatchObject({ value: 26, unit: "d" });
        expect(calculation("días entre 1 ene 2026 y 1 mar 2026", ES)).toMatchObject({ value: 59, unit: "d" });
        expect(day("in 3 weeks", EN)).toBe("Sun, 20 Dec 2026");
        expect(day("dentro de 3 semanas", ES)).toBe("Sun, 20 Dec 2026");
        expect(day("3 days ago", EN)).toBe("Thu, 26 Nov 2026");
        expect(day("hace 3 días", ES)).toBe("Thu, 26 Nov 2026");
        expect(day("hace un día", ES)).toBe("Sat, 28 Nov 2026");
        expect(day("3 días atrás", ES)).toBe("Thu, 26 Nov 2026");
        expect(day("hoy + 2 semanas", ES)).toBe("Sun, 13 Dec 2026");
        expect(day("mediodía en tokio", ES)).toBe("Sun 20:00");
    });
});

describe("whose words are read", () => {
    it("reads English in every locale, and another language only for its reader", () => {
        expect(value("50% de 100", ES)).toBe(50);
        expect(value("50% de 100", EN)).toBeNull();
        expect(value("10 km en millas", EN)).toBeNull();
        expect(day("mañana", EN)).toBeNull();
        expect(value("50% of 100", ES)).toBe(50);
        expect(day("tomorrow", ES)).toBe("Mon, 30 Nov 2026");
    });

    it("reads the language of the reader's region too, and every language when nothing is known", () => {
        expect(calculatorLocales(["en-US"])).toEqual(["en-US"]);
        expect(calculatorLocales(["en-US", "es-ES"])).toEqual(["en-US", "es-ES"]);
        expect(calculatorLocales(["es-MX"])).toEqual(["en-US", "es-ES"]);
        expect(calculatorLocales([undefined, null])).toEqual([...LOCALES]);
        expect(value("50% de 100", { locale: "en-US", numberLocale: "es-ES" })).toBe(50);
        expect(value("50% de 100", {})).toBe(50);
    });

    it("dims the connectors of the reader's languages on the card", () => {
        const dim = (query: string, tags: string[]) => calculationWords(query, calculatorVocabulary(tags)).filter((word) => word.dim).map((word) => word.text);
        expect(dim("10 km en millas", ["es-ES"])).toEqual(["en"]);
        expect(dim("10 km in miles", ["es-ES"])).toEqual(["in"]);
        expect(dim("10 km en millas", ["en-US"])).toEqual([]);
    });
});

describe("the region's number formats", () => {
    it("reads a decimal comma and thousands separators", () => {
        expect(calculate("1,5 * 2", { locale: "es-ES" })).toBe(3);
        expect(calculate("1.234.567 + 1", { locale: "es-ES" })).toBe(1234568);
        expect(calculate("1.234,5 * 2", { locale: "es-ES" })).toBe(2469);
        expect(calculate("1,234.5 * 2", { locale: "en-US" })).toBe(2469);
        expect(value("50% de 1.234,5", ES)).toBe(617.25);
    });

    it("leaves a number that reads two ways unanswered", () => {
        expect(calculate("1,000 + 1", { locale: "en-US" })).toBeNull();
        expect(calculate("1.234 * 2", { locale: "es-ES" })).toBeNull();
        expect(calculate("1.5 * 2", { locale: "es-ES" })).toBe(3);
        expect(calculate("1.234 * 2", { locale: "en-US" })).toBe(2.468);
    });

    it("reads a region's own thousands separator", () => {
        expect(calculate("1 234,5 * 2", { locale: "fr-FR" })).toBe(2469);
        expect(calculate("1 234,5 * 2", { locale: "fr-FR" })).toBe(2469);
        expect(calculate("1’234.5 * 2", { locale: "de-CH" })).toBe(2469);
    });
});

describe("words an app brings", () => {
    afterEach(() => unregisterCalculatorWords("test-app"));

    it("adds words for meanings that exist, in the app's languages", () => {
        registerCalculatorWords("test-app", {
            "en-US": { places: { "Europe/Madrid": ["head office"] } },
            "es-ES": { places: { "Europe/Madrid": ["la oficina central"] }, units: { km: ["kilometrazo"] } }
        });
        expect(calculation("time in head office", EN)?.time?.timeZone).toBe("Europe/Madrid");
        expect(calculation("hora en la oficina central", ES)?.time?.timeZone).toBe("Europe/Madrid");
        expect(calculation("hora en la oficina central", EN)).toBeNull();
        expect(value("2 kilometrazos en metros", ES)).toBeNull();
        expect(value("2 kilometrazo en metros", ES)).toBe(2000);
        unregisterCalculatorWords("test-app");
        expect(calculation("time in head office", EN)).toBeNull();
    });

    it("refuses a pack that is not words", () => {
        expect(() => registerCalculatorWords("test-app", { "es-ES": { keywords: { percentOf: [42] } } })).toThrow(/test-app/);
        expect(() => registerCalculatorWords("test-app", { "es-ES": { keywords: { unknownRole: ["x"] } } })).toThrow(/test-app/);
        expect(() => registerCalculatorWords("test-app", { "xx-XX": {} } as never)).toThrow(/xx-XX/);
        expect(() => registerCalculatorWords("test-app", { "es-ES": { places: { "Europe/Madrid": ["<b>"] } } })).toThrow(/test-app/);
    });
});

describe("guards", () => {
    const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
    const read = (path: string) => readFileSync(here(path), "utf8");

    it("every complete locale has a file with words for every role the parser reads", () => {
        for (const locale of LOCALES.filter((tag) => LOCALE_INFO[tag].complete)) {
            const raw = JSON.parse(read(`../src/messages/${locale}/calculator.json`));
            expect(calculatorWordsSchema.safeParse(raw).success, locale).toBe(true);
            for (const key of CALCULATOR_KEYWORDS) expect(Array.isArray(raw.keywords[key]), `${locale} keywords.${key}`).toBe(true);
            for (const key of TIME_KEYWORDS) expect(Array.isArray(raw.time[key]), `${locale} time.${key}`).toBe(true);
            for (const key of CALCULATOR_OPERATORS) expect(Array.isArray(raw.operators[key]), `${locale} operators.${key}`).toBe(true);
        }
    });

    it("the source locale names at least one word for every role, every weekday and every month", () => {
        const source = CALCULATOR_WORDS["en-US"]!;
        // Roles that only some languages have: Spanish says "3 metros cuadrados", English "3 square meters".
        const optional = new Set(["squareSuffix", "cubicSuffix", "agoBefore", "nextAfter", "lastAfter", "article"]);
        for (const key of CALCULATOR_KEYWORDS) if (!optional.has(key)) expect(source.keywords[key].length, key).toBeGreaterThan(0);
        for (const key of TIME_KEYWORDS) if (!optional.has(key)) expect(source.time[key].length, key).toBeGreaterThan(0);
        for (const [locale, pack] of Object.entries(CALCULATOR_WORDS)) {
            expect(Object.keys(pack.weekdays).sort(), locale).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
            expect(Object.keys(pack.months).length, locale).toBe(12);
        }
    });

    it("every unit, currency and place a locale names exists", () => {
        const currencies = new Set([...Intl.supportedValuesOf("currency"), "BTC", "ETH"]);
        for (const [locale, pack] of Object.entries(CALCULATOR_WORDS)) {
            for (const id of Object.keys(pack.units)) expect(unitById(id), `${locale} unit ${id}`).toBeDefined();
            for (const code of Object.keys(pack.currencies)) expect(currencies.has(code), `${locale} currency ${code}`).toBe(true);
            for (const zone of Object.keys(pack.places)) expect(() => new Intl.DateTimeFormat("en-US", { timeZone: zone }), `${locale} ${zone}`).not.toThrow();
        }
    });

    /** The parser's code without its comments: what it actually compares against. */
    const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

    it("the parser asks only for roles the locale files define", () => {
        const roles = new Set<string>([...CALCULATOR_KEYWORDS, ...TIME_KEYWORDS]);
        const source = code("../src/calculate.ts");
        const asked = [...source.matchAll(/\b(?:isWord|topLevel)\([^,]+,\s*([^)]*)\)/g)].flatMap((match) => [...match[1]!.matchAll(/"([^"]+)"/g)].map((word) => word[1]!));
        const patterns = [...source.matchAll(/readsAs\([^,]+,[^,]+,\s*\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\]/g)].flatMap((match) => [...match[1]!.matchAll(/"([^"]+)"/g)].map((word) => word[1]!)).filter((word) => word !== "%");
        expect(asked.length).toBeGreaterThan(10);
        for (const role of [...asked, ...patterns]) expect(roles.has(role), `"${role}" is asked for but no locale file defines it`).toBe(true);
    });

    it("no word a locale file holds is written into the parser", () => {
        // Notation, the same in every language: unit and step symbols, functions,
        // constants, am/pm, and the place abbreviations kept in code.
        const notation = new Set([
            "in", "ft", "mi", "min", "h", "d", "w", "y", "wk", "mo", "yr", "x", "e", "pi", "π", "tau", "phi", "am", "pm",
            "la", "sf", "uk", "hk", "est", "cst", "ny", "dec", "oct", "hex", "bin", "mar", "sat", "sun", "round", "st",
            // Names the platform gives things: Intl part types and styles, and the answer's own fields.
            "percent", "unit", "time", "day", "month", "decimal"
        ]);
        // A role's name ("what", "nearest") is how the parser asks for the words, not a word it reads.
        const roles = new Set<string>([...CALCULATOR_KEYWORDS, ...TIME_KEYWORDS]);
        const vocabulary = calculatorVocabulary();
        const known = new Set<string>([
            ...vocabulary.phrases.keys(), ...vocabulary.currencies.keys(), ...vocabulary.units.keys(), ...vocabulary.bases.keys(),
            ...vocabulary.roundingSteps.keys(), ...vocabulary.days.keys(), ...vocabulary.holidays.keys(), ...vocabulary.weekdays.keys(),
            ...vocabulary.months.keys(), ...vocabulary.places.keys(), ...Object.values(vocabulary.time).flat()
        ]);
        for (const file of ["../src/calculate.ts", "../src/calculator-time.ts", "../src/calculator-units.ts"]) {
            // A unit's id and its `intl` identifier are names for code, not words anybody types.
            const literals = [...code(file).replace(/\b(?:id|intl):\s*"[^"]*"/g, "").matchAll(/"([^"\\\n]{1,40})"/g)].map((match) => match[1]!.toLowerCase());
            const leaked = literals.filter((literal) => known.has(literal) && !notation.has(literal) && !roles.has(literal));
            expect(leaked, file).toEqual([]);
        }
    });
});

/**
 * The calculator's answer as Raycast's card shows it: the answer, and a pill
 * under each side saying exactly what it is - the moment and the zone for a
 * time, the unit or currency by name, the day the exchange rates are from.
 * Pure (Intl only), so the dashboard's palette and the desktop launcher's own
 * panel draw the same card from the same words; each passes its own text
 * (`CalculationCardWords`) in its own language.
 */

import { formatCalculation, type Calculation, type CalculationSource } from "./calculate.js";
import { unitById } from "./calculator-units.js";

/** The card's fixed words, in the reader's language. */
export interface CalculationCardWords {
    readonly noRate: string;
    readonly rateMissing: (from: string, to: string) => string;
    readonly hexadecimal: string;
    readonly binary: string;
    readonly octal: string;
    readonly base: (base: number) => string;
    readonly fraction: string;
    readonly percentage: string;
    readonly rates: (currency: string, date: string) => string;
    readonly answer: string;
}

/** The words in US English, for a surface with no catalog of its own (the desktop's panel). */
export const CALCULATION_CARD_WORDS_EN: CalculationCardWords = {
    noRate: "No rate",
    rateMissing: (from, to) => `No ${from} -> ${to} rate right now`,
    hexadecimal: "Hexadecimal",
    binary: "Binary",
    octal: "Octal",
    base: (base) => `Base ${base}`,
    fraction: "Fraction",
    percentage: "Percentage",
    rates: (currency, date) => `${currency}, rates of ${date}`,
    answer: "Answer"
};

/** Words the calculator reads past rather than as a value, English and Spanish. */
const CONNECTORS: ReadonlySet<string> = new Set([
    "in", "to", "as", "into", "of", "on", "off", "here", "is", "what", "the", "at", "from", "a", "an",
    "en", "de", "del", "el", "la", "los", "las", "aqui", "aquí", "es", "que", "qué"
]);

/** What was typed, word by word, each marked as read past or understood. */
export function calculationWords(query: string): { text: string; dim: boolean }[] {
    return query
        .split(/(\s+)/)
        .filter((part) => part.length > 0)
        .map((part) => ({ text: part, dim: CONNECTORS.has(part.toLowerCase()) }));
}

/** "2*3/4" written as it is read: "2 × 3 ÷ 4". */
function typeset(query: string): string {
    return query
        .replace(/\s*\*\s*/g, " × ")
        .replace(/\s*\/\s*/g, " ÷ ")
        .replace(/\s+/g, " ")
        .trim();
}

/** A unit's name, long and in the reader's language: "miles", "kilómetros". */
function unitName(unit: string, value: number, locale: string): string {
    const definition = unitById(unit);
    if (!definition?.intl) return unit;
    try {
        return new Intl.NumberFormat(locale, { style: "unit", unit: definition.intl, unitDisplay: "long" })
            .formatToParts(value)
            .filter((part) => part.type === "unit")
            .map((part) => part.value)
            .join("")
            .trim() || unit;
    } catch {
        return unit;
    }
}

/** A currency's name: "British pound", or the code itself when there is none. */
function currencyName(code: string, locale: string): string {
    try {
        return new Intl.DisplayNames(locale, { type: "currency" }).of(code) ?? code;
    } catch {
        return code;
    }
}

/** An amount written out in full: "100.00 US dollars", "5 kilometers". */
function amountInWords(source: CalculationSource, locale: string): string {
    if (source.currency !== null) {
        try {
            return new Intl.NumberFormat(locale, { style: "currency", currency: source.currency, currencyDisplay: "name" }).format(source.value);
        } catch {
            return `${source.value} ${source.currency}`;
        }
    }
    if (source.unit) {
        const definition = unitById(source.unit);
        if (definition?.intl) {
            try {
                return new Intl.NumberFormat(locale, { style: "unit", unit: definition.intl, unitDisplay: "long" }).format(source.value);
            } catch {
                // An engine without the unit: the symbol below says the same.
            }
        }
        return `${source.value} ${source.unit}`;
    }
    return String(source.value);
}

/** A moment with its zone: "December 2, 12:00 PM GMT+1". */
function momentText(at: number, timeZone: string | undefined, locale: string, withTime: boolean): string {
    try {
        return new Intl.DateTimeFormat(locale, {
            timeZone,
            month: "long",
            day: "numeric",
            ...(withTime ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" } : { weekday: "long", year: "numeric" })
        }).format(at);
    } catch {
        return new Date(at).toISOString();
    }
}

/** "2026-11-27" as the reader writes a day. */
function dayText(day: string, locale: string): string {
    const at = Date.parse(`${day}T00:00:00Z`);
    if (!Number.isFinite(at)) return day;
    return new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(at);
}

/** What the card shows: the big text and the pill on each side. */
export interface CalculationCardView {
    readonly answer: string;
    readonly questionPill: string;
    readonly answerPill: string;
}

/**
 * The pills of an answer. `now` and `readerZone` are the moment and the zone
 * the question was asked in, which a time's left pill is written in;
 * `numberLocale` is the reader's region for the answer's digits.
 */
export function calculationCardView(
    result: Calculation,
    query: string,
    {
        locale,
        numberLocale,
        now,
        readerZone,
        words
    }: { locale: string; numberLocale?: string; now: number; readerZone: string | undefined; words: CalculationCardWords }
): CalculationCardView {
    if (result.unavailable) {
        return {
            answer: words.noRate,
            questionPill: result.from ? currencyName(result.from, locale) : typeset(query),
            answerPill: words.rateMissing(result.from ?? "", result.currency ?? "")
        };
    }
    const answer = formatCalculation(result, locale, numberLocale);
    if (result.time) {
        const { at, timeZone, show } = result.time;
        if (show === "date") {
            const days = Math.round((at - now) / 86_400_000);
            let relative: string;
            try {
                relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
            } catch {
                relative = String(days);
            }
            return { answer, questionPill: momentText(now, readerZone, locale, false), answerPill: relative };
        }
        return {
            answer,
            questionPill: momentText(at, readerZone, locale, true),
            answerPill: momentText(at, timeZone, locale, true)
        };
    }
    const questionPill = result.source ? amountInWords(result.source, locale) : typeset(query);
    if (result.base) {
        const name =
            result.base === 16 ? words.hexadecimal : result.base === 2 ? words.binary : result.base === 8 ? words.octal : words.base(result.base);
        return { answer, questionPill, answerPill: name };
    }
    if (result.fraction) return { answer, questionPill, answerPill: words.fraction };
    if (result.unit === "%") return { answer, questionPill, answerPill: words.percentage };
    if (result.unit) return { answer, questionPill, answerPill: unitName(result.unit, result.value, locale) };
    if (result.currency !== null) {
        const name = currencyName(result.currency, locale);
        return {
            answer,
            questionPill,
            answerPill: result.ratesDate ? words.rates(name, dayText(result.ratesDate, locale)) : name
        };
    }
    return { answer, questionPill, answerPill: words.answer };
}

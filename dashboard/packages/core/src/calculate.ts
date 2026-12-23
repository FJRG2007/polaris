/**
 * The calculator in Polaris search: "2 * (3 + 4)" answers 14 as it is typed. One
 * definition, read by the dashboard's search panel and Polaris Desktop's
 * launcher, so both answer the same question the same way. What it answers is
 * what Raycast's calculator answers (manual.raycast.com/calculator, built on
 * Soulver): sums, percentages in words, units, currencies, number bases, and
 * times and dates (`calculator-time.ts`).
 *
 * A small recursive-descent parser over a fixed grammar, never `eval` or
 * `new Function`: what is typed into the panel is evaluated as arithmetic and
 * nothing else, so it cannot reach a variable, a property or a call that is not
 * in the tables below. It never fetches either: the moment it is, the reader's
 * time zone and exchange rates come in as `CalculatorContext`.
 *
 *     answer     := phrase | expression (convert target)?
 *     expression := term (("+" | "-") term)*
 *     term       := unary (("*" | "/" | "%") unary | "%" (percentOf | percentOn | percentOff) unary | implicit unary)*
 *     unary      := ("-" | "+") unary | percent
 *     percent    := power "%"?          (a "%" not followed by an operand)
 *     power      := primary (("^" | "**") unary)?
 *     primary    := currency? (number | constant | function "(" args ")" | "(" expression ")") (currency | unit)?
 *
 * Power binds tighter than unary minus, so "-2^2" is -4 as on paper, and is
 * right-associative through `unary`, so "2^3^2" is 2^9. A number next to a
 * bracket, a constant or a function multiplies: "2pi", "3(4 + 1)". A comma is a
 * decimal point as well as a dot: "1,5 * 2" is 3; a comma and a space separate a
 * function's arguments: "min(3, 5)".
 *
 * The words are not in this file: "of", "in", "rounded to", "square root of"
 * and the names of currencies and units are each language's, in
 * `messages/<locale>/calculator.json` (see `calculator-words.ts`). The tokenizer
 * reads a phrase into the roles it plays (`CalculatorKeyword`), and the grammar
 * below asks for roles, never for words - so "50% de 100" is "50% of 100" to a
 * Spanish reader, and English is read in every locale.
 *
 * A percentage reads the way Soulver (documentation.soulver.app, "200 + 10%" is
 * 220, "$100 + 10%" is $110) and a phone calculator read it: added to or taken
 * from an amount it is a share of that amount, so "539 + 21%" is 539 * 1.21 = 652.19 and "539 - 21%" is 425.81;
 * anywhere else it is a hundredth, so "539 * 21%" is 113.19 and "15% of 200" is
 * 30. "%" is a remainder only where an operand follows it ("10 % 3" is 1); one
 * followed by an operator, a closing bracket or the end is a percentage.
 *
 * A currency next to a number ("539€", "€539", "$10", "539 EUR") carries into
 * the answer, and so does a unit ("5 km", "3 kg"). Two currencies in one sum
 * need a rate: with one the second is converted, without one the answer says the
 * rate is missing - no answer beats a wrong one.
 */

import * as time from "./calculator-time.js";
import * as rates from "./calculator-rates.js";
import * as units from "./calculator-units.js";
import * as words from "./calculator-words.js";

/** A worked-out answer: the number, and what it is a number of. Only `value`
 *  and `currency` are always there; the rest appear when they apply. */
export interface Calculation {
    readonly value: number;
    /** An ISO 4217 code (or a crypto ticker), or null for a plain number. */
    readonly currency: string | null;
    /** A unit's symbol ("km", "°C", "d") from `calculator-units`, or "%". */
    readonly unit?: string;
    /** Written in this base: 16 is "0xFF", 2 is "0b1010". */
    readonly base?: number;
    /** A moment, shown as a clock or a date in `timeZone`; `value` is its epoch milliseconds. */
    readonly time?: time.CalculatedTime;
    /** The question needs an exchange rate Polaris does not have right now:
     *  `from` in `currency`. `value` is meaningless. */
    readonly unavailable?: "rates";
    readonly from?: string;
    /** The day the exchange rates used are from. */
    readonly ratesDate?: string;
    /** Written as a fraction, numerator over denominator: [7, 4] is "7/4". */
    readonly fraction?: readonly [number, number];
    /** What a conversion started from: "100 usd in gbp" is 100 in USD, "5 km
     *  in mi" is 5 in km. Only a conversion carries it. */
    readonly source?: CalculationSource;
}

/** The amount a conversion converted, in what it was measured in. */
export interface CalculationSource {
    readonly value: number;
    readonly currency: string | null;
    readonly unit?: string;
}

/** What a question is answered with, besides what is typed. */
export interface CalculatorContext {
    /** The reader's locale: it settles the order of "5/12", and "1.234.567"
     *  when `numberLocale` is left out. */
    readonly locale?: string;
    /** The locale the reader's region writes numbers in (`DisplayFormat.numberLocale`):
     *  it settles whether "1,5" is one and a half. */
    readonly numberLocale?: string;
    /** The moment it is, in epoch milliseconds. Without it, no time or date is answered. */
    readonly now?: number;
    /** The reader's IANA time zone; the platform's when left out. */
    readonly timeZone?: string;
    /** Exchange rates (`calculator-rates`), or null when there are none to hand. */
    readonly rates?: rates.CurrencyRates | null;
    /** The words read, when the caller built them (`calculatorVocabulary`). By
     *  default English and the languages of `locale` and `numberLocale`, or every
     *  language Polaris ships when neither is given. */
    readonly vocabulary?: words.CalculatorVocabulary;
}

/** A context with its words settled. */
type Resolved = CalculatorContext & { readonly vocabulary: words.CalculatorVocabulary };

type Fn = { readonly arity: number | "many"; readonly run: (...args: number[]) => number };

const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));
const integers = (args: number[]): boolean => args.every((arg) => Number.isInteger(arg));

const FUNCTIONS: ReadonlyMap<string, Fn> = new Map<string, Fn>([
    ["sqrt", { arity: 1, run: Math.sqrt }],
    ["cbrt", { arity: 1, run: Math.cbrt }],
    ["sin", { arity: 1, run: Math.sin }],
    ["cos", { arity: 1, run: Math.cos }],
    ["tan", { arity: 1, run: Math.tan }],
    ["asin", { arity: 1, run: Math.asin }],
    ["acos", { arity: 1, run: Math.acos }],
    ["atan", { arity: 1, run: Math.atan }],
    ["sinh", { arity: 1, run: Math.sinh }],
    ["cosh", { arity: 1, run: Math.cosh }],
    ["tanh", { arity: 1, run: Math.tanh }],
    ["csc", { arity: 1, run: (x) => 1 / Math.sin(x) }],
    ["sec", { arity: 1, run: (x) => 1 / Math.cos(x) }],
    ["cot", { arity: 1, run: (x) => 1 / Math.tan(x) }],
    ["exp", { arity: 1, run: Math.exp }],
    ["log", { arity: 1, run: Math.log10 }],
    ["log2", { arity: 1, run: Math.log2 }],
    ["ln", { arity: 1, run: Math.log }],
    ["abs", { arity: 1, run: Math.abs }],
    ["floor", { arity: 1, run: Math.floor }],
    ["ceil", { arity: 1, run: Math.ceil }],
    ["fact", { arity: 1, run: (x) => (Number.isInteger(x) && x >= 0 && x <= 170 ? factorial(x) : Number.NaN) }],
    // "round(123.456, -1)" is 120, "round(2.345, 2)" is 2.35.
    ["round", { arity: "many", run: (x, digits = 0) => (Number.isInteger(digits) && Math.abs(digits) <= 15 ? Math.round(x * 10 ** digits) / 10 ** digits : Number.NaN) }],
    ["min", { arity: "many", run: (...args) => Math.min(...args) }],
    ["max", { arity: "many", run: (...args) => Math.max(...args) }],
    ["gcd", { arity: "many", run: (...args) => (integers(args) ? args.reduce(gcd) : Number.NaN) }],
    ["lcm", { arity: "many", run: (...args) => (integers(args) ? args.reduce((a, b) => Math.abs(a * b) / gcd(a, b)) : Number.NaN) }]
]);

function factorial(n: number): number {
    let result = 1;
    for (let i = 2; i <= n; i += 1) result *= i;
    return result;
}

/** Functions whose answer is in the unit of what they were given ("round(5.4 km)"). */
const KEEPS_UNIT: ReadonlySet<string> = new Set(["abs", "floor", "ceil", "round", "min", "max"]);

const CONSTANTS: ReadonlyMap<string, number> = new Map([
    ["pi", Math.PI],
    ["π", Math.PI],
    ["e", Math.E],
    ["tau", 2 * Math.PI],
    ["phi", (1 + Math.sqrt(5)) / 2]
]);

/** The symbols read as a currency, each as the one it most often means. */
const CURRENCY_SYMBOLS: ReadonlyMap<string, string> = new Map([
    ["€", "EUR"],
    ["$", "USD"],
    ["£", "GBP"],
    ["¥", "JPY"],
    ["₹", "INR"],
    ["₩", "KRW"],
    ["₽", "RUB"],
    ["₺", "TRY"],
    ["₪", "ILS"],
    ["₴", "UAH"],
    ["₫", "VND"],
    ["₦", "NGN"],
    ["฿", "THB"],
    ["₱", "PHP"],
    ["₿", "BTC"]
]);

/** The codes read as a currency. A fixed list, and none that is also a word
 *  somebody searches for ("all", "cup", "try", "pen", "sol", "dot"), so no
 *  search turns into a sum. */
const CURRENCY_CODES: ReadonlySet<string> = new Set([
    "usd", "eur", "gbp", "jpy", "chf", "cad", "aud", "nzd", "mxn", "brl", "ars", "clp", "uyu", "cny", "hkd",
    "sgd", "krw", "inr", "idr", "myr", "thb", "vnd", "sek", "nok", "dkk", "isk", "pln", "czk", "huf", "bgn",
    "rub", "uah", "ils", "aed", "sar", "zar", "ngn", "egp", "ron", "twd", "qar", "kwd", "mad", "pkr", "bdt",
    "kes", "btc", "eth", "xrp", "ltc", "doge", "usdt", "usdc", "bnb", "xmr"
]);

/** Digits joined by dashes, dots or an "x" with no space or bracket - a date, a
 *  phone or invoice number, a version, a screen size - and a date in slashes:
 *  things somebody is looking up, not sums. "10 - 4" and "3 x 4" still are. */
const LOOKS_LIKE_AN_ID = /^(?:\d[\d.]*(?:[-x][\d.]+)+|\d+(?:\/\d+){2,})$/i;

/** Amounts with a decimal point joined by dashes - "226.36-87.10" - are a
 *  subtraction typed without spaces, not an id: no date, phone or version has a
 *  single decimal point in each part with digits after it. */
const DECIMAL_DIFFERENCE = /^(?:\d+\.\d+|\d+)(?:-(?:\d+\.\d+|\d+))+$/;
const HAS_DECIMAL_PART = /(?:^|-)\d+\.\d+(?=-|$)/;

/** Two whole numbers and one dash - "67-48" - are a subtraction typed without
 *  spaces too, unless the right part is as long as a phone number's ("555-1234")
 *  or the pair reads as a year and a month ("2026-12"). */
const TIGHT_DIFFERENCE = /^(\d+)-(\d{1,3})$/;
const YEAR_MONTH = /^(?:19|20)\d\d$/;

function looksLikeAnId(text: string): boolean {
    if (DECIMAL_DIFFERENCE.test(text) && HAS_DECIMAL_PART.test(text)) return false;
    const [, left = "", right = ""] = TIGHT_DIFFERENCE.exec(text) ?? [];
    if (right && !(YEAR_MONTH.test(left) && right.length <= 2 && Number(right) >= 1 && Number(right) <= 12)) return false;
    return LOOKS_LIKE_AN_ID.test(text);
}

/** Long enough for any sum somebody types, short enough to bound the work. */
const MAX_LENGTH = 200;
/** As many digits as an answer keeps: enough for any sum, few enough that the
 *  noise of binary fractions never shows. */
const SIGNIFICANT_DIGITS = 10;
/** The most digits a number format will write. */
const MAX_DIGITS = 21;
/** Brackets and signs nested deeper than this are not arithmetic anybody typed. */
const MAX_DEPTH = 64;

type Op = "+" | "-" | "*" | "/" | "%" | "^";

type Token =
    | { kind: "number"; value: number; base?: number }
    | { kind: "name"; value: string; keys?: ReadonlySet<words.CalculatorKeyword> }
    | { kind: "currency"; code: string }
    | { kind: "op"; value: Op }
    | { kind: "open" }
    | { kind: "close" }
    | { kind: "comma" };

class NotArithmetic extends Error {}

/** A conversion between two currencies with no rate for one of them.
 *  `asked` when the question was the conversion itself ("100 usd in gbp"),
 *  which is answered with the rate missing; a sum that mixes two currencies
 *  without a rate ("539€ + $10") stays no answer at all. */
class RateMissing extends Error {
    constructor(
        readonly from: string,
        readonly to: string,
        readonly asked = false
    ) {
        super();
    }
}

/** How the reader's region writes a number: a decimal comma ("1,5"), a decimal
 *  point, or neither known; and a thousands separator that is neither ("1 234"
 *  in France, "1'234" in Switzerland), when it is one. */
interface NumberStyle {
    readonly comma: boolean | null;
    readonly group: string | null;
}

function numberStyle(locale: string | undefined): NumberStyle {
    if (!locale) return { comma: null, group: null };
    try {
        const parts = new Intl.NumberFormat(locale).formatToParts(1234567.5);
        const decimal = parts.find((part) => part.type === "decimal")?.value;
        const group = parts.find((part) => part.type === "group")?.value ?? null;
        return { comma: decimal === ",", group: group === "," || group === "." ? null : group };
    } catch {
        return { comma: null, group: null };
    }
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A number with thousands separators that are not in doubt: "1,234.5",
 *  "1.234,5", "1,234,567", and "1.234.567" to a reader who writes a decimal
 *  comma. A lone "1,000" stays in doubt whatever the locale (see `tokenize`). */
function groupedNumber(rest: string, style: NumberStyle): { value: number; length: number } | null {
    const { comma } = style;
    if (style.group !== null) {
        // "1 234,5" or "1 234" in France (a narrow no-break space, or a plain
        // one typed for it), "1'234.5" in Switzerland: the region's own separator.
        const group = /\s/.test(style.group) ? "[\\s\\u00a0\\u202f]" : /['’]/.test(style.group) ? "['’]" : escapeRegex(style.group);
        const decimal = comma ? "," : "\\.";
        const own = new RegExp(`^(\\d{1,3}(?:${group}\\d{3})+)(${decimal}\\d+)?(?![\\d.,])`).exec(rest);
        if (own) return { value: Number(`${own[1]!.replace(/\D/g, "")}${(own[2] ?? "").replace(",", ".")}`), length: own[0].length };
    }
    const commas = /^(\d{1,3}(?:,\d{3})+)(\.\d+)?(?![\d,])/.exec(rest);
    if (commas) {
        const groups = commas[1]!.split(",").length - 1;
        if (groups > 1 || commas[2] !== undefined) {
            return { value: Number(`${commas[1]!.replace(/,/g, "")}${commas[2] ?? ""}`), length: commas[0].length };
        }
        return null;
    }
    const dots = /^(\d{1,3}(?:\.\d{3})+)(,\d+)?(?![\d.])/.exec(rest);
    if (dots) {
        const groups = dots[1]!.split(".").length - 1;
        // "1.234,5" is unambiguous; "1.234.567" only to a reader who writes a decimal comma.
        if (dots[2] !== undefined || (groups > 1 && comma === true)) {
            return { value: Number(`${dots[1]!.replace(/\./g, "")}${(dots[2] ?? "").replace(",", ".")}`), length: dots[0].length };
        }
    }
    return null;
}

/** A word in any script: "km", "kilómetros", "Größe", "π". */
const NAME = /^[\p{L}µ°º][\p{L}µ°º]*(?:[23²³]|\/[a-z]+)?/iu;

function tokenize(input: string, style: NumberStyle, vocabulary: words.CalculatorVocabulary): Token[] {
    const comma = style.comma;
    const tokens: Token[] = [];
    let index = 0;
    while (index < input.length) {
        const char = input[index]!;
        if (/\s/.test(char)) {
            index += 1;
            continue;
        }
        const rest = input.slice(index);
        // "0xFF", "0b1010", "0o17".
        const based = /^0(x[0-9a-f]+|b[01]+|o[0-7]+)(?![0-9a-z])/i.exec(rest);
        if (based) {
            const radix = { x: 16, b: 2, o: 8 }[based[1]![0]!.toLowerCase() as "x" | "b" | "o"];
            tokens.push({ kind: "number", value: Number.parseInt(based[1]!.slice(1), radix), base: radix });
            index += based[0].length;
            continue;
        }
        const grouped = groupedNumber(rest, style);
        if (grouped) {
            tokens.push({ kind: "number", value: grouped.value });
            index += grouped.length;
            continue;
        }
        // "2e3" is two thousand, as in a calculator; "2e" and "2 e" stay 2 times e.
        const number = /^(\d+(?:\.\d*|,\d+)?|[.,]\d+)(e[+-]?\d+(?![a-z]))?/i.exec(rest);
        if (number) {
            const mantissa = number[1]!;
            // "1,000" is a thousand to one reader and one to another, and a
            // Spanish reader types either: no answer beats a wrong one. "1,5" is not in doubt.
            if (/^\d+,\d{3}$/.test(mantissa)) throw new NotArithmetic();
            // "1.234" the same way, to a reader whose region groups thousands with a dot.
            if (comma === true && /^\d{1,3}\.\d{3}$/.test(mantissa)) throw new NotArithmetic();
            tokens.push({ kind: "number", value: Number(`${mantissa.replace(",", ".")}${number[2] ?? ""}`) });
            index += number[0].length;
            continue;
        }
        // A phrase of the reader's languages: "plus", "por ciento", "square
        // root of", "de" - read as the operator or the roles it stands for.
        const phrase = vocabulary.phraseAt.exec(rest);
        const meaning = phrase ? vocabulary.phrases.get(words.normalizeWord(phrase[0])) : undefined;
        if (phrase && meaning) {
            const text = words.normalizeWord(phrase[0]);
            if (meaning.op) tokens.push({ kind: "op", value: meaning.op });
            else if (meaning.percent) tokens.push({ kind: "op", value: "%" });
            else tokens.push({ kind: "name", value: text, keys: meaning.keys });
            index += phrase[0].length;
            continue;
        }
        // A currency by name: "dollars", "libras esterlinas".
        const currency = vocabulary.currencyAt.exec(rest);
        const code = currency ? vocabulary.currencies.get(words.normalizeWord(currency[0])) : undefined;
        if (currency && code) {
            tokens.push({ kind: "currency", code });
            index += currency[0].length;
            continue;
        }
        const name = NAME.exec(rest);
        if (name) {
            let word = name[0];
            // "m/s" and "m2" are units; "a/b" is a word and a division.
            if (/[23²³]$|\//.test(word) && !units.unitNamed(word, vocabulary.units) && !FUNCTIONS.has(word.toLowerCase())) {
                word = /^[^23²³/]+/.exec(word)![0];
            }
            const lower = word.toLowerCase();
            // "3 x 4" is a product, the way it is written by hand.
            if (lower === "x") tokens.push({ kind: "op", value: "*" });
            else if (CURRENCY_CODES.has(lower)) tokens.push({ kind: "currency", code: lower.toUpperCase() });
            else tokens.push({ kind: "name", value: lower });
            index += word.length;
            continue;
        }
        if (input.startsWith("**", index)) {
            tokens.push({ kind: "op", value: "^" });
            index += 2;
            continue;
        }
        const symbol = CURRENCY_SYMBOLS.get(char);
        if (symbol) tokens.push({ kind: "currency", code: symbol });
        else if (char === "(") tokens.push({ kind: "open" });
        else if (char === ")") tokens.push({ kind: "close" });
        else if (char === "," && /^,\s/.test(rest)) tokens.push({ kind: "comma" });
        else if (char === "+" || char === "-" || char === "/" || char === "%" || char === "^")
            tokens.push({ kind: "op", value: char });
        else if (char === "*" || char === "×") tokens.push({ kind: "op", value: "*" });
        else if (char === "÷") tokens.push({ kind: "op", value: "/" });
        else if (char === "−") tokens.push({ kind: "op", value: "-" });
        else throw new NotArithmetic();
        index += 1;
    }
    return tokens;
}

/** What a number is a number of: money in a currency, or a unit. */
type Measure = { readonly money: string } | { readonly unit: units.UnitDefinition };

/** A value on its way up: the number, what it measures, and whether it is a
 *  bare percentage ("21%"), which an addition or a subtraction reads as a share
 *  of what it is added to. */
interface Part {
    readonly value: number;
    readonly measure: Measure | null;
    readonly percent: boolean;
    /** Written in another base, which an answer keeps when nothing else says otherwise. */
    readonly base?: number;
}

const plain = (value: number, percent = false): Part => ({ value, measure: null, percent });

/** A parsed piece of what was typed, and whether it took any working: a bare
 *  "42" or "pi" is something being searched for, not a sum. */
interface Worked {
    readonly part: Part;
    readonly worked: boolean;
    readonly ratesDate?: string;
}

const sameMeasure = (a: Measure, b: Measure): boolean =>
    "money" in a ? "money" in b && a.money === b.money : "unit" in b && a.unit.id === b.unit.id;

class Evaluator {
    private position = 0;
    private depth = 0;
    worked = false;
    ratesDate: string | undefined;

    constructor(
        private readonly tokens: readonly Token[],
        private readonly context: Resolved
    ) {}

    /** The whole of `tokens` as one expression. */
    run(): Worked {
        if (this.tokens.length === 0) throw new NotArithmetic();
        const part = this.expression();
        if (this.position !== this.tokens.length) throw new NotArithmetic();
        return { part, worked: this.worked, ...(this.ratesDate ? { ratesDate: this.ratesDate } : {}) };
    }

    /** `part` written in `measure`: converted when it measures the same kind of
     *  thing, taken as it is when it is a plain number. */
    convert(part: Part, measure: Measure): Part {
        if (part.measure === null) return { ...part, measure, percent: false };
        if ("money" in measure) {
            if (!("money" in part.measure)) throw new NotArithmetic();
            if (part.measure.money === measure.money) return part;
            const value = rates.convertCurrency(part.value, part.measure.money, measure.money, this.context.rates);
            if (value === null) throw new RateMissing(part.measure.money, measure.money);
            this.ratesDate = this.context.rates?.date;
            return { value, measure, percent: false };
        }
        if (!("unit" in part.measure) || part.measure.unit.family !== measure.unit.family) throw new NotArithmetic();
        return { value: units.convertUnit(part.value, part.measure.unit, measure.unit), measure, percent: false };
    }

    private peek(at = this.position): Token | undefined {
        return this.tokens[at];
    }

    private isOp(value: string): boolean {
        const token = this.peek();
        return token?.kind === "op" && token.value === value;
    }


    private descend(): void {
        this.depth += 1;
        if (this.depth > MAX_DEPTH) throw new NotArithmetic();
    }

    /** Whether what sits at `at` starts an operand, which makes a "%" before it a remainder. */
    private operandAt(at: number): boolean {
        const token = this.peek(at);
        return token?.kind === "number" || token?.kind === "open" || token?.kind === "name" || token?.kind === "currency";
    }

    private expression(): Part {
        this.descend();
        let left = this.term();
        while (this.isOp("+") || this.isOp("-")) {
            const op = (this.tokens[this.position++] as { value: string }).value;
            const right = this.term();
            this.worked = true;
            if (right.percent) {
                // "539 + 21%": the amount and 21% of it, as every calculator reads it.
                const amount = left.value * right.value;
                left = { ...left, value: op === "+" ? left.value + amount : left.value - amount, percent: false };
                continue;
            }
            // "1 m + 20 cm" is in meters; "5 km + 3" is 8 km.
            const measure = left.measure ?? right.measure;
            const a = measure ? this.convert(left, measure) : left;
            const b = measure ? this.convert(right, measure) : right;
            left = { value: op === "+" ? a.value + b.value : a.value - b.value, measure, percent: false, ...this.baseOf(left, right) };
        }
        this.depth -= 1;
        return left;
    }

    private baseOf(left: Part, right: Part): { base?: number } {
        const base = left.base ?? right.base;
        return base ? { base } : {};
    }

    private term(): Part {
        let part = this.unary();
        for (;;) {
            // "15% of 200", "20% off 80", "5% on 30": the share, not the remainder.
            const share = this.isOp("%") ? percentWord(this.peek(this.position + 1)) : null;
            if (share !== null) {
                this.position += 2;
                const whole = this.unary();
                const ratio = part.value / 100;
                const factor = share === "share" ? ratio : share === "raise" ? 1 + ratio : 1 - ratio;
                part = { ...whole, value: whole.value * factor, percent: false };
                this.worked = true;
                continue;
            }
            if (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
                const op = (this.tokens[this.position++] as { value: string }).value;
                const right = this.unary();
                part = this.product(part, op, right);
                this.worked = true;
                continue;
            }
            // "2pi", "3(4 + 1)", "2 sqrt(9)": side by side is a product.
            const next = this.peek();
            if (next && (next.kind === "open" || (next.kind === "name" && !joins(next)))) {
                part = this.product(part, "*", this.unary());
                this.worked = true;
                continue;
            }
            return part;
        }
    }

    /** `left op right` for "*", "/" and "%", keeping the one unit there is. */
    private product(left: Part, op: string, right: Part): Part {
        const base = this.baseOf(left, right);
        if (left.measure !== null && right.measure !== null) {
            // "3 km / 500 m" is a ratio; "10 EUR * 2 USD" is nothing.
            if (op === "*") throw new NotArithmetic();
            const b = this.convert(right, left.measure);
            return { value: op === "/" ? left.value / b.value : left.value % b.value, measure: op === "/" ? null : left.measure, percent: false };
        }
        if (right.measure !== null && op !== "*") throw new NotArithmetic();
        const value = op === "*" ? left.value * right.value : op === "/" ? left.value / right.value : left.value % right.value;
        return { value, measure: left.measure ?? right.measure, percent: false, ...base };
    }

    private unary(): Part {
        if (this.isOp("-") || this.isOp("+")) {
            const negative = this.isOp("-");
            this.position += 1;
            this.descend();
            const part = this.unary();
            this.depth -= 1;
            return negative ? { ...part, value: -part.value } : part;
        }
        return this.percentage();
    }

    private percentage(): Part {
        const part = this.power();
        // "21%" before an operator, a bracket or the end; "10 % 3" is left to `term`.
        if (this.isOp("%") && !this.operandAt(this.position + 1)) {
            if (part.measure !== null) throw new NotArithmetic();
            this.position += 1;
            return plain(part.value / 100, true);
        }
        return part;
    }

    private power(): Part {
        const base = this.primary();
        if (!this.isOp("^")) return base;
        this.position += 1;
        this.descend();
        const exponent = this.unary();
        this.depth -= 1;
        if (base.measure !== null || exponent.measure !== null) throw new NotArithmetic();
        this.worked = true;
        return plain(base.value ** exponent.value);
    }

    private bracketed(): Part {
        if (this.peek()?.kind !== "open") throw new NotArithmetic();
        this.position += 1;
        const part = this.expression();
        if (this.peek()?.kind !== "close") throw new NotArithmetic();
        this.position += 1;
        return part;
    }

    /** "min(3, 5)": the arguments of a function, each one an expression. */
    private args(): Part[] {
        if (this.peek()?.kind !== "open") throw new NotArithmetic();
        this.position += 1;
        const args = [this.expression()];
        while (this.peek()?.kind === "comma") {
            this.position += 1;
            args.push(this.expression());
        }
        if (this.peek()?.kind !== "close") throw new NotArithmetic();
        this.position += 1;
        return args;
    }

    /** "539€", "539 EUR", "(5 + 3)$", "5 km", "3 sq ft": what is written after an amount. */
    private suffixed(part: Part): Part {
        const token = this.peek();
        if (token?.kind === "currency") {
            if (part.measure !== null) throw new NotArithmetic();
            this.position += 1;
            return { ...part, measure: { money: token.code } };
        }
        if (token?.kind !== "name" || part.measure !== null) return part;
        // "min(" is a function, not minutes.
        if (FUNCTIONS.has(token.value) && this.peek(this.position + 1)?.kind === "open") return part;
        const unit = this.unitHere();
        return unit ? { ...part, measure: { unit } } : part;
    }

    /** The unit named by the words at the current position, consumed, or null. */
    private unitHere(): units.UnitDefinition | null {
        const names: string[] = [];
        for (let at = this.position; at < this.tokens.length && names.length < 4; at += 1) {
            const token = this.tokens[at]!;
            if (token.kind !== "name") break;
            names.push(token.value);
        }
        const unitWords = this.context.vocabulary.units;
        // "3 sq ft", "2 square meters": an area from a length.
        const first = this.peek();
        const prefix = isWord(first, "squarePrefix") ? "²" : isWord(first, "cubicPrefix") ? "³" : null;
        if (prefix) {
            const length = units.unitAt(names, 1, unitWords);
            if (length?.unit.family === "length") {
                const unit = units.unitById(`${length.unit.id}${prefix}`);
                if (unit) {
                    this.position += 1 + length.length;
                    return unit;
                }
            }
        }
        const found = units.unitAt(names, 0, unitWords);
        if (!found) return null;
        // "3 metros cuadrados": the same, said after the length.
        const after = this.peek(this.position + found.length);
        const suffix = isWord(after, "squareSuffix") ? "²" : isWord(after, "cubicSuffix") ? "³" : null;
        if (suffix && found.unit.family === "length") {
            const unit = units.unitById(`${found.unit.id}${suffix}`);
            if (unit) {
                this.position += found.length + 1;
                return unit;
            }
        }
        this.position += found.length;
        return found.unit;
    }

    /** The measure a conversion target names - "mi", "gbp", "$" - consumed, or null. */
    target(): Measure | null {
        const token = this.peek();
        if (token?.kind === "currency") {
            this.position += 1;
            return { money: token.code };
        }
        const unit = this.unitHere();
        return unit ? { unit } : null;
    }

    atEnd(): boolean {
        return this.position === this.tokens.length;
    }

    private primary(): Part {
        const token = this.peek();
        if (!token) throw new NotArithmetic();
        if (token.kind === "currency") {
            // "€539", "$10": a currency written before the amount.
            this.position += 1;
            const next = this.peek();
            if (next?.kind !== "number" && next?.kind !== "open") throw new NotArithmetic();
            const part = this.primary();
            if (part.measure !== null) throw new NotArithmetic();
            return { ...part, measure: { money: token.code } };
        }
        if (token.kind === "number") {
            this.position += 1;
            return this.suffixed({ value: token.value, measure: null, percent: false, ...(token.base ? { base: token.base } : {}) });
        }
        if (token.kind === "open") return this.suffixed(this.bracketed());
        if (token.kind === "name") {
            this.position += 1;
            // "square root of 625", "cube root of 27".
            if (isWord(token, "squareRootOf", "cubeRootOf")) {
                const part = this.unary();
                if (part.measure !== null) throw new NotArithmetic();
                this.worked = true;
                return plain(isWord(token, "squareRootOf") ? Math.sqrt(part.value) : Math.cbrt(part.value));
            }
            const fn = FUNCTIONS.get(token.value);
            if (fn) {
                const args = this.args();
                if (fn.arity !== "many" && args.length !== fn.arity) throw new NotArithmetic();
                const measure = args[0]!.measure;
                if (args.some((arg) => arg !== args[0] && arg.measure !== null && (measure === null || !sameMeasure(arg.measure, measure)))) {
                    throw new NotArithmetic();
                }
                if (measure !== null && !KEEPS_UNIT.has(token.value)) throw new NotArithmetic();
                // "round(5.4 km, 1)": only the first argument carries the unit.
                const value = fn.run(...args.map((arg) => arg.value));
                this.worked = true;
                return { value, measure, percent: false };
            }
            const constant = CONSTANTS.get(token.value);
            if (constant !== undefined) return this.suffixed(plain(constant));
        }
        throw new NotArithmetic();
    }
}

/** Whether a word plays one of these roles in the reader's languages. */
const isWord = (token: Token | undefined, ...keys: words.CalculatorKeyword[]): boolean =>
    token?.kind === "name" && token.keys !== undefined && keys.some((key) => token.keys!.has(key));

/** A word that joins a phrase ("of", "in", "de"), which never multiplies what stands before it. */
const joins = (token: Token): boolean => token.kind === "name" && token.keys !== undefined && token.keys.size > 0;

/** Which share a word after a percentage asks for: "15% of", "20% off", "5% on". */
function percentWord(token: Token | undefined): Share | null {
    if (isWord(token, "percentOff")) return "cut";
    if (isWord(token, "percentOn")) return "raise";
    if (isWord(token, "percentOf")) return "share";
    return null;
}

/** "15% of" is a share of the amount, "5% on" raises it, "20% off" cuts it. */
type Share = "share" | "raise" | "cut";

/** The indexes of words playing `key` in `tokens`, outside any bracket. */
function topLevel(tokens: readonly Token[], key: words.CalculatorKeyword): number[] {
    const found: number[] = [];
    let depth = 0;
    tokens.forEach((token, index) => {
        if (token.kind === "open") depth += 1;
        else if (token.kind === "close") depth -= 1;
        else if (depth === 0 && isWord(token, key)) found.push(index);
    });
    return found;
}

const isPercent = (token: Token | undefined): boolean => token?.kind === "op" && token.value === "%";

/** Whether `tokens` from `at` read exactly as `pattern` ("%" for a percent sign,
 *  an optional role as `["article"]`, which may be there or not). */
function readsAs(tokens: readonly Token[], at: number, pattern: readonly (words.CalculatorKeyword | "%" | readonly [words.CalculatorKeyword])[]): boolean {
    let index = at;
    for (const step of pattern) {
        if (typeof step !== "string") {
            if (isWord(tokens[index], step[0])) index += 1;
            continue;
        }
        if (step === "%" ? !isPercent(tokens[index]) : !isWord(tokens[index], step)) return false;
        index += 1;
    }
    return index === tokens.length;
}

/** A worked answer from one of the shapes it can take. */
type Answer = {
    readonly part: Part;
    readonly ratesDate?: string;
    readonly asPercent?: boolean;
    readonly base?: number;
    readonly fraction?: readonly [number, number];
    readonly source?: Part;
};

/** The words in `tokens` joined by spaces, or null when any is not a word. */
function wordsOf(tokens: readonly Token[]): string | null {
    if (tokens.length === 0 || !tokens.every((token) => token.kind === "name")) return null;
    return tokens.map((token) => (token as { value: string }).value).join(" ");
}

/**
 * The step a rounding phrase after "to" asks for: "nearest hundredth" is 0.01,
 * "the nearest 5" is 5, "2 decimals" and "2 decimal places" are 0.01, "a la
 * centena más cercana" is 100. A step named with no "nearest" counts only after
 * "rounded" or an article ("redondeado a la décima"). Null when it is not one.
 */
function roundingStep(target: readonly Token[], vocabulary: words.CalculatorVocabulary, rounded: boolean): number | null {
    const article = isWord(target[0], "the");
    let rest = article ? target.slice(1) : target;
    let nearest = false;
    if (isWord(rest[0], "nearest")) {
        nearest = true;
        rest = isWord(rest[1], "the") ? rest.slice(2) : rest.slice(1);
    } else if (rest.length > 1 && isWord(rest[rest.length - 1], "nearest")) {
        nearest = true;
        rest = rest.slice(0, -1);
    }
    const only = rest[0];
    if (nearest && rest.length === 1 && only?.kind === "number") return only.value > 0 ? only.value : null;
    if (nearest || rounded || article) {
        const named = wordsOf(rest);
        const step = named === null ? undefined : vocabulary.roundingSteps.get(named);
        if (step !== undefined) return step;
        if (nearest) return null;
    }
    if (only?.kind !== "number" || rest.length !== 2 || !isWord(rest[1], "decimals")) return null;
    return Number.isInteger(only.value) && only.value >= 0 && only.value <= 15 ? 10 ** -only.value : null;
}

/** `value` to the nearest multiple of `step`, halves away from zero, without
 *  the binary noise that makes 1.005 round down. */
function roundTo(value: number, step: number): number {
    const units = Math.round(Math.abs(value) / step + 1e-9);
    return Math.sign(value) * Number((units * step).toPrecision(15)) || 0;
}

/** The simplest fraction within a hair of `value` (continued fractions,
 *  denominators up to a million), or null when there is none that close. */
function fractionOf(value: number): [number, number] | null {
    const sign = value < 0 ? -1 : 1;
    const x = Math.abs(value);
    let [h0, h1, k0, k1] = [0, 1, 1, 0];
    let rest = x;
    for (let step = 0; step < 64; step += 1) {
        const whole = Math.floor(rest);
        [h0, h1] = [h1, whole * h1 + h0];
        [k0, k1] = [k1, whole * k1 + k0];
        if (k1 > 1e6 || !Number.isSafeInteger(h1)) return null;
        if (Math.abs(h1 / k1 - x) <= 1e-9 * Math.max(1, x)) return [sign * h1, k1];
        if (rest === whole) return null;
        rest = 1 / (rest - whole);
    }
    return null;
}

/** Where the words that ask for a fraction start: "as fraction", "as a fraction",
 *  "in fractions", "como fracción". */
function asksForFraction(tokens: readonly Token[]): number | null {
    for (const at of [tokens.length - 3, tokens.length - 2]) {
        if (at > 0 && readsAs(tokens, at, ["convert", ["article"], "fraction"])) return at;
    }
    return null;
}

function answerOf(tokens: readonly Token[], context: Resolved): Answer | null {
    const run = (slice: readonly Token[]): Worked => new Evaluator(slice, context).run();
    /** What `slice` comes to, as an answer, even when it took no working ("3.14159"). */
    const whole = (slice: readonly Token[]): Answer => answerOf(slice, context) ?? { part: run(slice).part };

    // "1.75 as fraction", "0.125 as a fraction": "7/4", "1/8".
    const fractionAt = asksForFraction(tokens);
    if (fractionAt !== null) {
        const answer = whole(tokens.slice(0, fractionAt));
        if (answer.part.measure !== null || answer.part.percent || answer.asPercent || answer.base || answer.fraction) throw new NotArithmetic();
        const fraction = fractionOf(answer.part.value);
        if (fraction === null) throw new NotArithmetic();
        return { part: plain(answer.part.value), fraction };
    }

    // "3.14159 to nearest hundredth", "10 ft in m to 2 decimals", "1234 rounded to the nearest hundred".
    for (const at of topLevel(tokens, "roundTo").reverse()) {
        const rounded = isWord(tokens[at - 1], "rounded");
        const step = roundingStep(tokens.slice(at + 1), context.vocabulary, rounded);
        if (step === null) continue;
        const end = rounded ? at - 1 : at;
        if (end <= 0) throw new NotArithmetic();
        const answer = whole(tokens.slice(0, end));
        if (answer.part.percent || answer.base || answer.fraction) throw new NotArithmetic();
        return { ...answer, part: { ...answer.part, value: roundTo(answer.part.value, step), base: undefined } };
    }
    /** Both sides as plain numbers in one measure, for a ratio. */
    const ratio = (a: readonly Token[], b: readonly Token[]): [number, number] => {
        const left = run(a).part;
        const right = run(b).part;
        if (left.percent || right.percent) throw new NotArithmetic();
        if (left.measure === null && right.measure === null) return [left.value, right.value];
        if (left.measure === null || right.measure === null) throw new NotArithmetic();
        const evaluator = new Evaluator([], context);
        return [left.value, evaluator.convert(right, left.measure).value];
    };
    const percentOf = (value: number): Answer => ({ part: plain(value * 100), asPercent: true });

    // "50 to 75 is what %", "40 to 90 as %": the change as a percentage.
    for (const at of topLevel(tokens, "changeTo")) {
        const tail = tokens.slice(at + 1);
        const whatAt = tail.findIndex((token, index) => isWord(token, "is", "asShare") && (readsAs(tail, index, ["is", "what", "%"]) || readsAs(tail, index, ["asShare", "%"])));
        if (whatAt <= 0) continue;
        const [from, to] = ratio(tokens.slice(0, at), tail.slice(0, whatAt));
        return percentOf((to - from) / from);
    }

    for (const at of topLevel(tokens, "is")) {
        const left = tokens.slice(0, at);
        const rest = tokens.slice(at + 1);
        // "20 is what % of 200", "180 is what % off 200", "180 is what % on 150".
        const shareAt = percentWord(rest[2]);
        if (isWord(rest[0], "what") && isPercent(rest[1]) && shareAt !== null) {
            const [part, whole] = ratio(left, rest.slice(3));
            const word = shareAt;
            return percentOf(word === "share" ? part / whole : word === "cut" ? (whole - part) / whole : (part - whole) / whole);
        }
        // "1/8 is what %".
        if (readsAs(rest, 0, ["what", "%"])) {
            const { part } = run(left);
            if (part.measure !== null || part.percent) throw new NotArithmetic();
            return percentOf(part.value);
        }
        // "20 is 10% of what", "180 is 10% off what", "220 is 10% on what".
        const last = rest.length - 1;
        const shareOf = percentWord(rest[last - 1]);
        if (isWord(rest[last], "what") && shareOf !== null) {
            const share = run(rest.slice(0, last - 1)).part;
            if (!share.percent) throw new NotArithmetic();
            const amount = run(left).part;
            const word = shareOf;
            const factor = word === "share" ? share.value : word === "cut" ? 1 - share.value : 1 + share.value;
            return { part: { ...amount, value: amount.value / factor, percent: false } };
        }
    }

    // "20 as a % of 200", "750 m as % of 3 km".
    for (const at of topLevel(tokens, "asShare")) {
        const rest = tokens.slice(at + 1);
        const skip = isWord(rest[0], "article") ? 1 : 0;
        if (isPercent(rest[skip]) && isWord(rest[skip + 1], "percentOf")) {
            const [part, whole] = ratio(tokens.slice(0, at), rest.slice(skip + 2));
            return percentOf(part / whole);
        }
    }

    // "5 km in mi", "100 usd to gbp", "255 in hex", "255 to base 7", "0.35 as %".
    const conversions = topLevel(tokens, "convert").reverse();
    for (const at of conversions) {
        if (at === 0) continue;
        const target = tokens.slice(at + 1);
        const left = tokens.slice(0, at);
        if (target.length === 1 && isPercent(target[0])) {
            const { part } = run(left);
            if (part.measure !== null || part.percent) throw new NotArithmetic();
            return percentOf(part.value);
        }
        const radix = baseTarget(target, context.vocabulary);
        if (radix !== null) {
            const { part } = run(left);
            if (part.measure !== null || part.percent || !Number.isSafeInteger(part.value)) throw new NotArithmetic();
            return { part, base: radix };
        }
        const evaluator = new Evaluator(target, context);
        const measure = evaluator.target();
        if (measure === null || !evaluator.atEnd()) continue;
        let worked = run(left);
        if (worked.part.percent) throw new NotArithmetic();
        if (worked.part.measure === null && "unit" in measure) {
            // "5 in cm" is five inches in centimeters, not 5 cm; a plain "5 to cm" is no
            // question. Only a conversion word that is itself a unit reads that way.
            const joiner = tokens[at]!;
            if (joiner.kind !== "name" || !units.unitNamed(joiner.value, context.vocabulary.units)) throw new NotArithmetic();
            worked = run(tokens.slice(0, at + 1));
        }
        let converted: Part;
        try {
            converted = evaluator.convert(worked.part, measure);
        } catch (error) {
            if (error instanceof RateMissing) throw new RateMissing(error.from, error.to, true);
            throw error;
        }
        const ratesDate = evaluator.ratesDate ?? worked.ratesDate;
        return { part: { ...converted, base: undefined }, source: worked.part, ...(ratesDate ? { ratesDate } : {}) };
    }

    const worked = run(tokens);
    if (!worked.worked) return null;
    return { part: worked.part, ...(worked.ratesDate ? { ratesDate: worked.ratesDate } : {}) };
}

/** "hex", "binary", "base 7": the base a conversion asks for, or null. */
function baseTarget(target: readonly Token[], vocabulary: words.CalculatorVocabulary): number | null {
    if (target.length === 1 && target[0]!.kind === "name") return vocabulary.bases.get(target[0]!.value) ?? null;
    if (target.length === 2 && isWord(target[0], "base") && target[1]!.kind === "number") {
        const radix = target[1]!.value;
        return Number.isInteger(radix) && radix >= 2 && radix <= 36 ? radix : null;
    }
    return null;
}

/** Currency symbols, so "€2026-11-24" is looked up like "2026-11-24". */
const SYMBOLS = new RegExp(`[${[...CURRENCY_SYMBOLS.keys()].join("")}]`, "g");

/** What is typed without its currencies, for telling an id from a sum. */
function withoutCurrency(text: string): string {
    return text
        .replace(SYMBOLS, "")
        .replace(/[a-z]+/gi, (word) => (CURRENCY_CODES.has(word.toLowerCase()) ? "" : word))
        .trim();
}

/** The reader's time zone, or the platform's. */
function zoneOf(context: CalculatorContext): string {
    if (context.timeZone) return context.timeZone;
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Whether the locale writes a month before the day ("12/25" in the US). */
function monthFirst(locale: string | undefined): boolean {
    try {
        const parts = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }).formatToParts(0);
        return parts.findIndex((part) => part.type === "month") < parts.findIndex((part) => part.type === "day");
    } catch {
        return false;
    }
}

/**
 * The answer to what is typed, when it is a question the calculator answers -
 * or null when it is not one, so the panel goes on searching for it. A bare
 * number or constant is not a sum, and neither is anything that does not come
 * out as a finite number.
 */
export function calculation(input: string, given: CalculatorContext = {}): Calculation | null {
    const text = input.normalize("NFC").trim();
    if (!text || text.length > MAX_LENGTH) return null;
    const context: Resolved = { ...given, vocabulary: given.vocabulary ?? words.calculatorVocabulary([given.locale, given.numberLocale]) };
    if (context.now !== undefined && Number.isFinite(context.now)) {
        const timeZone = zoneOf(context);
        const answer = time.timeAnswer(text, { now: context.now, timeZone, monthFirst: monthFirst(context.locale), words: context.vocabulary });
        if (answer) {
            if ("time" in answer) return { value: answer.time.at, currency: null, time: answer.time };
            return { value: tidy(answer.value), currency: null, unit: answer.unit };
        }
    }
    // Something to work with, so a word that happens to spell "e" stays a search.
    if (!/\d|\bpi\b|\be\b|\btau\b|\bphi\b|π/i.test(text)) return null;
    if (looksLikeAnId(withoutCurrency(text))) return null;
    try {
        const answer = answerOf(tokenize(text, numberStyle(context.numberLocale ?? context.locale), context.vocabulary), context);
        if (answer === null) return null;
        const { part } = answer;
        if (!Number.isFinite(part.value)) return null;
        const value = tidy(part.value);
        const extra = { ...(answer.ratesDate ? { ratesDate: answer.ratesDate } : {}), ...sourceOf(answer.source) };
        if (answer.fraction) return { value, currency: null, fraction: answer.fraction };
        if (answer.asPercent) return { value, currency: null, unit: "%" };
        const base = answer.base ?? part.base;
        if (base && base !== 10 && part.measure === null && Number.isSafeInteger(part.value)) {
            return { value: part.value, currency: null, base };
        }
        if (part.measure === null) return { value, currency: null, ...extra };
        if ("money" in part.measure) return { value, currency: part.measure.money, ...extra };
        return { value, currency: null, unit: part.measure.unit.id, ...extra };
    } catch (error) {
        if (error instanceof RateMissing && error.asked) return { value: 0, currency: error.to, unavailable: "rates", from: error.from };
        if (error instanceof NotArithmetic || error instanceof RateMissing) return null;
        throw error;
    }
}

/** A conversion's starting amount, as `Calculation.source`, when it was measured in something. */
function sourceOf(part: Part | undefined): { source?: CalculationSource } {
    if (!part || part.measure === null || !Number.isFinite(part.value)) return {};
    const value = tidy(part.value);
    if ("money" in part.measure) return { source: { value, currency: part.measure.money } };
    return { source: { value, currency: null, unit: part.measure.unit.id } };
}

/** Floating point noise off the end: 0.1 + 0.2 is 0.3. */
function tidy(value: number): number {
    const tidied = Number(value.toPrecision(calculationDigits(value)));
    return Object.is(tidied, -0) ? 0 : tidied;
}

/** The number a sum comes to, or null when it is not one (see `calculation`).
 *  A moment, or an answer waiting on a rate, is not a number. */
export function calculate(input: string, context: CalculatorContext = {}): number | null {
    const result = calculation(input, context);
    if (result === null || result.time || result.unavailable) return null;
    return result.value;
}

/** The digits an answer is shown and kept with: the fraction is cut to fit,
 *  never a digit of the whole part, so "12345678901 + 1" is 12345678902. */
export function calculationDigits(value: number): number {
    const whole = Math.abs(value) < 1 ? 0 : Math.floor(Math.log10(Math.abs(value))) + 1;
    return Math.min(MAX_DIGITS, Math.max(SIGNIFICANT_DIGITS, whole));
}

/** The decimals a currency is written with: 2 for euros, 0 for yen. A crypto
 *  ticker `Intl` does not know is written with up to 8. */
function currencyDigits(currency: string): number | null {
    try {
        // Only the digit count is read, which is the currency's and the same in
        // every locale - so a fixed one, never the reader's region.
        return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
        return null;
    }
}

/** Tickers `Intl` formats as a currency but whose amounts need more than its two decimals. */
const CRYPTO: ReadonlySet<string> = new Set(["BTC", "ETH", "XRP", "LTC", "DOGE", "USDT", "USDC", "BNB", "XMR"]);

/** The answer as it is copied: plain digits a calculator or a sheet reads back,
 *  never "1e+21" or a currency sign, so it reads back as the same number here
 *  and in a sheet. An amount of money keeps its currency's decimals: "652.19". */
export function calculationText(value: number, currency: string | null = null): string {
    // Fixed "en-US" on purpose: copied digits are read back by a calculator or a
    // sheet, which expect a decimal point whatever the reader's region.
    if (currency !== null && !CRYPTO.has(currency)) {
        const digits = currencyDigits(currency);
        if (digits !== null) {
            return new Intl.NumberFormat("en-US", {
                useGrouping: false,
                minimumFractionDigits: digits,
                maximumFractionDigits: digits
            }).format(value);
        }
    }
    return new Intl.NumberFormat("en-US", {
        useGrouping: false,
        maximumSignificantDigits: calculationDigits(value)
    }).format(value);
}

/** An integer written in `base`: "0xFF", "0b1010", "0o17", or bare digits for any other base. */
function basedText(value: number, base: number): string {
    const prefix = base === 16 ? "0x" : base === 2 ? "0b" : base === 8 ? "0o" : "";
    const digits = Math.abs(value).toString(base).toUpperCase();
    return `${value < 0 ? "-" : ""}${prefix}${digits}`;
}

/** "7/4", "-1/8", or the whole number alone when the denominator is 1. */
function fractionText([numerator, denominator]: readonly [number, number]): string {
    return denominator === 1 ? String(numerator) : `${numerator}/${denominator}`;
}

function timeText(result: Calculation & { time: time.CalculatedTime }, locale?: string): string {
    const { at, timeZone, show } = result.time;
    const options: Intl.DateTimeFormatOptions =
        show === "time"
            ? { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" }
            : show === "date"
              ? { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric" }
              : { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" };
    return new Intl.DateTimeFormat(locale, options).format(at);
}

/** The answer as it is shown, in the reader's locale: "652,19 €" in Spain,
 *  "€652.19" in the US, "1.234,5" for a plain number in Germany, "3,11 mi",
 *  "26 días", "12,5 %", "0xFF", "Tue 9:00". An answer waiting on a rate shows
 *  the two currencies, "USD -> GBP", for the caller to put words around.
 *
 *  `numberLocale` is how the reader's region writes numbers, which may not be
 *  their language's (`DisplayFormat.numberLocale`). Anything with words in it -
 *  a weekday, a unit spelled out - stays in `locale`. */
export function formatCalculation(result: Calculation, locale?: string, numberLocale: string | undefined = locale): string {
    const digits = calculationDigits(result.value);
    if (result.unavailable) return `${result.from ?? ""} -> ${result.currency ?? ""}`;
    if (result.time) return timeText(result as Calculation & { time: time.CalculatedTime }, locale);
    if (result.base) return basedText(result.value, result.base);
    if (result.fraction) return fractionText(result.fraction);
    if (result.unit === "%") {
        return new Intl.NumberFormat(numberLocale, { style: "percent", maximumSignificantDigits: digits }).format(result.value / 100);
    }
    if (result.unit) {
        const unit = units.unitById(result.unit);
        if (unit?.intl) {
            // A unit spelled out is words, and words are the language's.
            return new Intl.NumberFormat(unit.long ? locale : numberLocale, {
                style: "unit",
                unit: unit.intl,
                unitDisplay: unit.long ? "long" : "short",
                maximumSignificantDigits: digits
            }).format(result.value);
        }
        return `${new Intl.NumberFormat(numberLocale, { maximumSignificantDigits: digits }).format(result.value)} ${result.unit}`;
    }
    if (result.currency !== null) {
        if (CRYPTO.has(result.currency) || currencyDigits(result.currency) === null) {
            return `${new Intl.NumberFormat(numberLocale, { maximumSignificantDigits: digits }).format(result.value)} ${result.currency}`;
        }
        return new Intl.NumberFormat(numberLocale, { style: "currency", currency: result.currency }).format(result.value);
    }
    return new Intl.NumberFormat(numberLocale, { maximumSignificantDigits: digits }).format(result.value);
}

/** What copying an answer puts on the clipboard: plain digits for a number or
 *  money ("652.19"), the digits and the unit for a measure ("3.106855961 mi"),
 *  "12.5%", "0xFF", and a moment as it is shown. Nothing for an answer waiting
 *  on a rate. */
export function calculationCopy(result: Calculation, locale?: string): string {
    if (result.unavailable) return "";
    if (result.time) return timeText(result as Calculation & { time: time.CalculatedTime }, locale);
    if (result.base) return basedText(result.value, result.base);
    if (result.fraction) return fractionText(result.fraction);
    if (result.unit === "%") return `${calculationText(result.value)}%`;
    if (result.unit) return `${calculationText(result.value)} ${result.unit}`;
    return calculationText(result.value, result.currency);
}

export type { CurrencyRates } from "./calculator-rates.js";
export type { FeedFetch, RateSource } from "./calculator-rates.js";
export { parseCurrencyRates, parseRateFeed, RATE_FEED_URL, RATES_FRESH_MS, rateSource } from "./calculator-rates.js";
export { unitById } from "./calculator-units.js";

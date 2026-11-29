/**
 * The calculator in Polaris search: "2 * (3 + 4)" answers 14 as it is typed. One
 * definition, read by the dashboard's search panel and Polaris Desktop's
 * launcher, so both answer the same sum the same way.
 *
 * A small recursive-descent parser over a fixed grammar, never `eval` or
 * `new Function`: what is typed into the panel is evaluated as arithmetic and
 * nothing else, so it cannot reach a variable, a property or a call that is not
 * in the table below.
 *
 *     expression := term (("+" | "-") term)*
 *     term       := unary (("*" | "/" | "%") unary | "%" "of" unary | implicit unary)*
 *     unary      := ("-" | "+") unary | percent
 *     percent    := power "%"?          (a "%" not followed by an operand)
 *     power      := primary (("^" | "**") unary)?
 *     primary    := currency? (number | constant | function "(" expression ")" | "(" expression ")") currency?
 *
 * Power binds tighter than unary minus, so "-2^2" is -4 as on paper, and is
 * right-associative through `unary`, so "2^3^2" is 2^9. A number next to a
 * bracket, a constant or a function multiplies: "2pi", "3(4 + 1)". A comma is a
 * decimal point as well as a dot: "1,5 * 2" is 3.
 *
 * A percentage reads the way Soulver (documentation.soulver.app, "200 + 10%" is
 * 220, "$100 + 10%" is $110) and a phone calculator read it: added to or taken
 * from an amount it is a share of that amount, so "539 + 21%" is 539 * 1.21 = 652.19 and "539 - 21%" is 425.81;
 * anywhere else it is a hundredth, so "539 * 21%" is 113.19 and "15% of 200" is
 * 30. "%" is a remainder only where an operand follows it ("10 % 3" is 1); one
 * followed by an operator, a closing bracket or the end is a percentage.
 *
 * A currency next to a number ("539€", "€539", "$10", "539 EUR") carries into
 * the answer. Two different currencies in one sum have no answer: without a rate
 * any answer would be wrong.
 */

/** A worked-out sum: the number, and the currency it is in when one was typed. */
export interface Calculation {
    readonly value: number;
    /** An ISO 4217 code, or null for a plain number. */
    readonly currency: string | null;
}

const FUNCTIONS: ReadonlyMap<string, (value: number) => number> = new Map([
    ["sqrt", Math.sqrt],
    ["sin", Math.sin],
    ["cos", Math.cos],
    ["tan", Math.tan],
    ["log", Math.log10],
    ["ln", Math.log],
    ["abs", Math.abs],
    ["round", Math.round],
    ["floor", Math.floor],
    ["ceil", Math.ceil]
]);

const CONSTANTS: ReadonlyMap<string, number> = new Map([
    ["pi", Math.PI],
    ["e", Math.E]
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
    ["₱", "PHP"]
]);

/** The codes read as a currency. A fixed list, and none that is also a word
 *  somebody searches for ("all", "cup", "try", "pen"), so no search turns into a sum. */
const CURRENCY_CODES: ReadonlySet<string> = new Set([
    "usd", "eur", "gbp", "jpy", "chf", "cad", "aud", "nzd", "mxn", "brl", "ars", "clp", "uyu", "cny", "hkd",
    "sgd", "krw", "inr", "idr", "myr", "thb", "vnd", "sek", "nok", "dkk", "isk", "pln", "czk", "huf", "bgn",
    "rub", "uah", "ils", "aed", "sar", "zar", "ngn", "egp"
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

function looksLikeAnId(text: string): boolean {
    if (DECIMAL_DIFFERENCE.test(text) && HAS_DECIMAL_PART.test(text)) return false;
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

type Token =
    | { kind: "number"; value: number }
    | { kind: "name"; value: string }
    | { kind: "currency"; code: string }
    | { kind: "op"; value: "+" | "-" | "*" | "/" | "%" | "^" }
    | { kind: "open" }
    | { kind: "close" };

class NotArithmetic extends Error {}

function tokenize(input: string): Token[] {
    const tokens: Token[] = [];
    let index = 0;
    while (index < input.length) {
        const char = input[index]!;
        if (/\s/.test(char)) {
            index += 1;
            continue;
        }
        // "2e3" is two thousand, as in a calculator; "2e" and "2 e" stay 2 times e.
        const number = /^(\d+(?:[.,]\d*)?|[.,]\d+)(e[+-]?\d+(?![a-z]))?/i.exec(input.slice(index));
        if (number) {
            const mantissa = number[1]!;
            // "1,000" is a thousand to one reader and one to another: no answer
            // beats a wrong one. "1,5" and "3,1416" are not in doubt.
            if (/^\d+,\d{3}$/.test(mantissa)) throw new NotArithmetic();
            tokens.push({ kind: "number", value: Number(`${mantissa.replace(",", ".")}${number[2] ?? ""}`) });
            index += number[0].length;
            continue;
        }
        const name = /^[a-z]+/i.exec(input.slice(index));
        if (name) {
            const word = name[0].toLowerCase();
            // "3 x 4" is a product, the way it is written by hand.
            if (word === "x") tokens.push({ kind: "op", value: "*" });
            else if (CURRENCY_CODES.has(word)) tokens.push({ kind: "currency", code: word.toUpperCase() });
            else tokens.push({ kind: "name", value: word });
            index += name[0].length;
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

/** What was worked out, and whether it took any working: a bare "42" or "pi"
 *  is something being searched for, not a sum. */
interface Evaluation extends Calculation {
    readonly worked: boolean;
}

/** A value on its way up, and whether it is a bare percentage ("21%"), which
 *  an addition or a subtraction reads as a share of what it is added to. */
interface Part {
    readonly value: number;
    readonly percent: boolean;
}

function evaluate(tokens: readonly Token[]): Evaluation {
    let position = 0;
    let depth = 0;
    let worked = false;
    let currency: string | null = null;

    const peek = (): Token | undefined => tokens[position];
    const isOp = (value: string): boolean => {
        const token = peek();
        return token?.kind === "op" && token.value === value;
    };
    const descend = (): void => {
        depth += 1;
        if (depth > MAX_DEPTH) throw new NotArithmetic();
    };
    const priced = (code: string): void => {
        // "539€ + $10": without a rate, no answer beats a wrong one.
        if (currency !== null && currency !== code) throw new NotArithmetic();
        currency = code;
    };
    /** Whether what sits at `at` starts an operand, which makes a "%" before it a remainder. */
    const operandAt = (at: number): boolean => {
        const token = tokens[at];
        return token?.kind === "number" || token?.kind === "open" || token?.kind === "name" || token?.kind === "currency";
    };

    function expression(): number {
        descend();
        let value = term().value;
        while (isOp("+") || isOp("-")) {
            const op = (tokens[position++] as { value: string }).value;
            const right = term();
            // "539 + 21%": the amount and 21% of it, as every calculator reads it.
            const amount = right.percent ? value * right.value : right.value;
            value = op === "+" ? value + amount : value - amount;
            worked = true;
        }
        depth -= 1;
        return value;
    }

    function term(): Part {
        let part = unary();
        for (;;) {
            // "15% of 200": the share, not the remainder.
            const after = tokens[position + 1];
            if (isOp("%") && after?.kind === "name" && after.value === "of") {
                position += 2;
                part = { value: (part.value * unary().value) / 100, percent: false };
                worked = true;
                continue;
            }
            if (isOp("*") || isOp("/") || isOp("%")) {
                const op = (tokens[position++] as { value: string }).value;
                const right = unary().value;
                const value = part.value;
                part = { value: op === "*" ? value * right : op === "/" ? value / right : value % right, percent: false };
                worked = true;
                continue;
            }
            // "2pi", "3(4 + 1)", "2 sqrt(9)": side by side is a product.
            const next = peek();
            if (next && (next.kind === "open" || next.kind === "name")) {
                part = { value: part.value * unary().value, percent: false };
                worked = true;
                continue;
            }
            return part;
        }
    }

    function unary(): Part {
        if (isOp("-") || isOp("+")) {
            const negative = isOp("-");
            position += 1;
            descend();
            const part = unary();
            depth -= 1;
            return negative ? { value: -part.value, percent: part.percent } : part;
        }
        return percent();
    }

    function percent(): Part {
        const value = power();
        // "21%" before an operator, a bracket or the end; "10 % 3" is left to `term`.
        if (isOp("%") && !operandAt(position + 1)) {
            position += 1;
            return { value: value / 100, percent: true };
        }
        return { value, percent: false };
    }

    function power(): number {
        const base = primary();
        if (!isOp("^")) return base;
        position += 1;
        descend();
        const exponent = unary().value;
        depth -= 1;
        worked = true;
        return base ** exponent;
    }

    function bracketed(): number {
        if (peek()?.kind !== "open") throw new NotArithmetic();
        position += 1;
        const value = expression();
        if (peek()?.kind !== "close") throw new NotArithmetic();
        position += 1;
        return value;
    }

    /** "539€", "539 EUR", "(5 + 3)$": a currency written after the amount. */
    function suffixed(value: number): number {
        const token = peek();
        if (token?.kind === "currency") {
            position += 1;
            priced(token.code);
        }
        return value;
    }

    function primary(): number {
        const token = peek();
        if (!token) throw new NotArithmetic();
        if (token.kind === "currency") {
            // "€539", "$10": a currency written before the amount.
            position += 1;
            priced(token.code);
            const next = peek();
            if (next?.kind !== "number" && next?.kind !== "open") throw new NotArithmetic();
            return primary();
        }
        if (token.kind === "number") {
            position += 1;
            return suffixed(token.value);
        }
        if (token.kind === "open") return suffixed(bracketed());
        if (token.kind === "name") {
            position += 1;
            const fn = FUNCTIONS.get(token.value);
            if (fn) {
                const value = fn(bracketed());
                worked = true;
                return value;
            }
            const constant = CONSTANTS.get(token.value);
            if (constant !== undefined) return constant;
        }
        throw new NotArithmetic();
    }

    const value = expression();
    if (position !== tokens.length) throw new NotArithmetic();
    return { value, currency, worked };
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

/**
 * The answer to what is typed, with its currency, when it is a sum - or null
 * when it is not one, so the panel goes on searching for it. A bare number or
 * constant is not a sum, and neither is anything that does not come out as a
 * finite number.
 */
export function calculation(input: string): Calculation | null {
    const text = input.trim();
    if (!text || text.length > MAX_LENGTH) return null;
    // Something to work with, so a word that happens to spell "e" stays a search.
    if (!/\d|\bpi\b|\be\b/i.test(text)) return null;
    if (looksLikeAnId(withoutCurrency(text))) return null;
    try {
        const { value, currency, worked } = evaluate(tokenize(text));
        if (!worked || !Number.isFinite(value)) return null;
        // Floating point noise off the end: 0.1 + 0.2 is 0.3.
        const tidy = Number(value.toPrecision(calculationDigits(value)));
        return { value: Object.is(tidy, -0) ? 0 : tidy, currency };
    } catch (error) {
        if (error instanceof NotArithmetic) return null;
        throw error;
    }
}

/** The number a sum comes to, or null when it is not one (see `calculation`). */
export function calculate(input: string): number | null {
    return calculation(input)?.value ?? null;
}

/** The digits an answer is shown and kept with: the fraction is cut to fit,
 *  never a digit of the whole part, so "12345678901 + 1" is 12345678902. */
export function calculationDigits(value: number): number {
    const whole = Math.abs(value) < 1 ? 0 : Math.floor(Math.log10(Math.abs(value))) + 1;
    return Math.min(MAX_DIGITS, Math.max(SIGNIFICANT_DIGITS, whole));
}

/** The decimals a currency is written with: 2 for euros, 0 for yen. */
function currencyDigits(currency: string): number {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** The answer as it is copied: plain digits a calculator or a sheet reads back,
 *  never "1e+21" or a currency sign, so it reads back as the same number here
 *  and in a sheet. An amount of money keeps its currency's decimals: "652.19". */
export function calculationText(value: number, currency: string | null = null): string {
    if (currency !== null) {
        const digits = currencyDigits(currency);
        return new Intl.NumberFormat("en-US", {
            useGrouping: false,
            minimumFractionDigits: digits,
            maximumFractionDigits: digits
        }).format(value);
    }
    return new Intl.NumberFormat("en-US", {
        useGrouping: false,
        maximumSignificantDigits: calculationDigits(value)
    }).format(value);
}

/** The answer as it is shown, in the reader's locale: "652,19 €" in Spain,
 *  "€652.19" in the US, "1.234,5" for a plain number in Germany. */
export function formatCalculation(result: Calculation, locale?: string): string {
    if (result.currency !== null) {
        return new Intl.NumberFormat(locale, { style: "currency", currency: result.currency }).format(result.value);
    }
    return new Intl.NumberFormat(locale, { maximumSignificantDigits: calculationDigits(result.value) }).format(
        result.value
    );
}

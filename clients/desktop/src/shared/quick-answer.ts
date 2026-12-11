/**
 * Answers worked out on the computer as they are typed: arithmetic
 * (`2^10 / 4`, `sqrt(2) * pi`, `539€ + 21%`), unit and currency conversions
 * (`5 km to mi`, `100 f in c`, `100 usd in gbp`), times and dates
 * (`time in tokyo`, `days until 25 dec`). Every one of them is
 * `@polaris/core`'s calculator, the one the dashboard's search panel uses, so
 * the launcher answers exactly what the panel answers - never `eval`: what is
 * typed into the launcher is text, not code.
 */

import * as calc from "@polaris/core/calculate";
import * as words from "@polaris/core/calculator-words";
import { CALCULATION_CARD_WORDS_EN, calculationCardView, calculationWords } from "@polaris/core/calculation-card";

/** The launcher's own panel is English-only. */
const LOCALE = "en-US";

/** What is typed is read in English and in the computer's own language
 *  ("50% de 100" on a Spanish system), as the dashboard reads its reader's. */
const VOCABULARY = words.calculatorVocabulary([LOCALE, new Intl.DateTimeFormat().resolvedOptions().locale]);

export interface QuickAnswer {
    /** The answer as it is shown and copied. */
    readonly value: string;
    /** What it was worked out from: what was typed. */
    readonly label: string;
    /** What Enter copies when it is not `value`: plain digits for an amount of
     *  money shown with its sign, "652.19" for "€652.19". */
    readonly copy?: string;
    /** Money is in it, so exchange rates are worth reading. */
    readonly money?: true;
    /** It needs an exchange rate there is none of right now: `value` says
     *  which, and there is nothing to copy. */
    readonly unavailable?: true;
    /** The card the panel draws it on, as the dashboard's palette draws it. */
    readonly card?: QuickAnswerCard;
}

/** Raycast's calculator card: what was typed on the left, the answer on the right, a pill under each. */
export interface QuickAnswerCard {
    readonly question: readonly { readonly text: string; readonly dim: boolean }[];
    readonly answer: string;
    readonly questionPill: string;
    readonly answerPill: string;
}

/** What a question is answered with besides what is typed: the moment it is
 *  (without it no time or date is answered) and the exchange rates to hand. */
export interface QuickAnswerContext {
    readonly now?: number;
    readonly rates?: calc.CurrencyRates | null;
    /** The last answer, as plain digits: what `ans` means in what is typed. */
    readonly ans?: string | null;
}

/** An answer that is a bare number, the only kind a sum can carry on from. */
const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const CONTINUE_OPERATORS = "+-*/x^%";
const TIGHT_OPERATORS = "*/x^%";

/** `ans` (or "resultado", its Spanish name) in what is typed, spelled as the last
 *  answer in brackets; the text as it is when there is no answer yet (and the word
 *  is then just an unknown word). */
export function withAnswer(text: string, ans: string | null | undefined): string {
    return ans && PLAIN_NUMBER.test(ans) ? text.replace(/\b(?:ans|resultado)\b/gi, `(${ans})`) : text;
}

/**
 * An answer with no formatting (Raycast's Copy Unformatted Answer): the digits of
 * a number without the reader's grouping marks or unit signs, with a point for a
 * decimal comma, `1,234.5 km` -> `1234.5`. `copy` is the plain digits the
 * calculator already gave for money. An answer that is not a single number (a
 * date, a time) is returned as it is.
 */
export function unformattedAnswer(value: string, copy: string | undefined, locale: string): string {
    if (copy && PLAIN_NUMBER.test(copy)) return copy;
    const parts = new Intl.NumberFormat(locale).formatToParts(-12345.6);
    const group = parts.find((part) => part.type === "group")?.value ?? ",";
    const decimal = parts.find((part) => part.type === "decimal")?.value ?? ".";
    const found = value.match(/\d[\d.,\s  ']*/g);
    if (!found || found.length !== 1 || /[:/]/.test(value) || !/^[^\p{L}\d]*\d/u.test(value)) return value;
    const digits = (found[0] ?? "").trim().split(group).join("").replace(/[\s  ']/g, "").replace(decimal, ".");
    if (!PLAIN_NUMBER.test(digits)) return value;
    return /(^|[^\d])-\s?\d/.test(value) ? `-${digits}` : digits;
}

/**
 * A physical calculator's "carry on": with an answer showing, an operator typed
 * as the next character after the text starts the next step from that answer,
 * `2+3` then `*` gives `5 *`. Null when the key is just text: the caret is not
 * at the end, more than one character came in (a paste), the answer is not a
 * bare number, the text is not a sum, or it is a sum whose last step the
 * operator would bind tighter than (`2+3` then `*` is `2+3*...`, which the
 * reader may mean).
 */
export function continueQuery(previous: string, typed: string, answer: string | null | undefined, caretAtEnd: boolean): string | null {
    if (!caretAtEnd || !answer || !PLAIN_NUMBER.test(answer) || typed.length !== previous.length + 1 || !typed.startsWith(previous)) return null;
    const operator = typed.slice(-1);
    if (!CONTINUE_OPERATORS.includes(operator)) return null;
    const sum = previous.trim();
    if (!sum || /[+\-*/x^%(,]$/i.test(sum) || evaluate(sum) === null || /[a-z]\s+(to|in|as)\s+[a-z]/i.test(sum)) return null;
    // Brackets folded away, a + or - between two terms is a lower step than * / ^ %.
    const flat = sum.replace(/\([^()]*\)/g, "0");
    if (TIGHT_OPERATORS.includes(operator) && /[\w.)]\s*[+-]/.test(flat.replace(/\d[eE][+-]/g, "0"))) return null;
    return `${answer} ${operator}`;
}

/** The value of an arithmetic expression, or null when it is not one. The
 *  dashboard's search panel works sums out with the same parser. */
export function evaluate(text: string): number | null {
    return calc.calculate(text, { vocabulary: VOCABULARY });
}

/** `5 km to mi`, `100f in c`: the converted value as plain digits, or null
 *  when it is not a conversion between units of one kind. */
export function convert(text: string): QuickAnswer | null {
    const result = calc.calculation(text, { locale: LOCALE, vocabulary: VOCABULARY });
    // Only a conversion carries what it converted from ("5 km" of "5 km to mi").
    if (!result?.unit || result.unit === "%" || !result.source) return null;
    return { value: calc.calculationText(result.value), label: text.trim() };
}

/** The quick answer to what was typed, or null. A bare number or word is not a question. */
export function quickAnswer(text: string, context: QuickAnswerContext = {}): QuickAnswer | null {
    const label = text.trim();
    const { ans, ...rest } = context;
    const result = calc.calculation(withAnswer(label, ans), { locale: LOCALE, vocabulary: VOCABULARY, ...rest });
    if (result === null) return null;
    const view = calculationCardView(result, label, { locale: LOCALE, now: context.now ?? Date.now(), readerZone: undefined, words: CALCULATION_CARD_WORDS_EN });
    const card: QuickAnswerCard = { question: calculationWords(label, VOCABULARY), ...view };
    if (result.unavailable) return { value: `No ${result.from ?? ""} -> ${result.currency ?? ""} rate right now`, label, money: true, unavailable: true, card };
    const value = calc.formatCalculation(result, LOCALE);
    const copy = calc.calculationCopy(result, LOCALE);
    return { value, label, card, ...(copy === value ? {} : { copy }), ...(result.currency === null ? {} : { money: true as const }) };
}

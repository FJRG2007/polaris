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
    const result = calc.calculation(label, { locale: LOCALE, vocabulary: VOCABULARY, ...context });
    if (result === null) return null;
    const view = calculationCardView(result, label, { locale: LOCALE, now: context.now ?? Date.now(), readerZone: undefined, words: CALCULATION_CARD_WORDS_EN });
    const card: QuickAnswerCard = { question: calculationWords(label, VOCABULARY), ...view };
    if (result.unavailable) return { value: `No ${result.from ?? ""} -> ${result.currency ?? ""} rate right now`, label, money: true, unavailable: true, card };
    const value = calc.formatCalculation(result, LOCALE);
    const copy = calc.calculationCopy(result, LOCALE);
    return { value, label, card, ...(copy === value ? {} : { copy }), ...(result.currency === null ? {} : { money: true as const }) };
}

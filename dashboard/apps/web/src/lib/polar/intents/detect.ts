/**
 * Which chat questions Polar answers without a model: a translation, the
 * weather somewhere, and anything `@polaris/core`'s calculator reads - a sum or
 * a percentage, a unit or currency conversion, the time in a place, a date or
 * a span of days. A question read here is answered by `run.ts` with a widget
 * and no model tokens at all.
 *
 * Pure and deterministic: the moment it is, the reader's zone and language and
 * the exchange rates come in as arguments, so the same question always reads
 * the same way. The words are data (`words.ts`).
 *
 * The detector would rather miss than misread. A question that mentions code
 * ("translate this function to Python"), points back at the conversation
 * ("translate that to French"), or names something that is not a language is
 * left to the model, which can see the conversation.
 */

import * as core from "@polaris/core";
import { INTENT_WORDS, type IntentWords } from "@/lib/polar/intents/words";

/** Longest question read here; anything longer is a conversation, not a lookup. */
export const INTENT_QUESTION_MAX = 600;
/** Longest text translated on the fast path; the card holds 2000 characters. */
export const INTENT_TRANSLATE_MAX = 1_500;
/** At most this many words for a question sent to the light tier. */
const LIGHT_WORDS_MAX = 14;
/** Words that only make sense with the conversation in view; "it" is left out,
 *  being as often the weather's subject ("is it raining") as a reference. */
const POINTING = /\b(this|that|these|those|above|esto|eso|estos|esos|aquello|anterior)\b/;

export type CalcShape = "calculator" | "conversion" | "time" | "date";

export type DetectedIntent =
    | { kind: "translate"; text: string; to: string | null }
    | { kind: "weather"; place: string }
    | { kind: "calc"; shape: CalcShape; expression: string; result: core.Calculation };

export type Detection =
    | { tier: 1; intent: DetectedIntent }
    /** A calculation that needs exchange rates the caller did not pass. */
    | { tier: 1; needsRates: true }
    /** Reads like a widget question this file could not take apart. */
    | { tier: 2 }
    | null;

export interface DetectContext {
    /** The reader's language, such as `es-ES`. */
    readonly locale: string;
    readonly timeZone: string;
    readonly now: number;
    /** Exchange rates, or undefined when they have not been read for this question. */
    readonly rates?: core.CurrencyRates | null;
}

const COMBINING = /[̀-ͯ]/g;

/** Each character of `text` folded, with where it came from: lower case, no
 *  accents, no opening marks, a run of spaces as one. */
function foldMap(text: string): { folded: string; at: number[] } {
    let folded = "";
    const at: number[] = [];
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index]!;
        if (char === "¿" || char === "¡") continue;
        if (/\s/.test(char)) {
            if (folded.endsWith(" ")) continue;
            folded += " ";
            at.push(index);
            continue;
        }
        for (const piece of char.normalize("NFD").replace(COMBINING, "").toLowerCase()) {
            folded += piece;
            at.push(index);
        }
    }
    return { folded, at };
}

/** Lower case, no accents or opening marks, trimmed of closing punctuation. */
export function fold(text: string): string {
    return foldMap(text)
        .folded.trim()
        .replace(/[?.!=:]+$/, "")
        .trim();
}

/** The span of `original` that folds to `captured`, in the person's own
 *  spelling and case; `captured` itself when it is not found. */
function originalSpan(original: string, captured: string): string {
    const { folded, at } = foldMap(original);
    const start = folded.indexOf(captured);
    if (start < 0) return captured;
    const end = start + captured.length - 1;
    return original.slice(at[start], (at[end] ?? original.length - 1) + 1);
}

/** Strips one pair of quotes around a text to translate. */
function unquote(text: string): string {
    const match = /^["'“”‘’«»](.+)["'“”‘’«»]$/.exec(text.trim());
    return (match?.[1] ?? text).trim();
}

/** The languages a translation can be asked into, by code. */
export const LANGUAGE_CODES = [
    "ar", "bg", "ca", "cs", "da", "de", "el", "en", "es", "et", "eu", "fa", "fi", "fr", "ga", "gl",
    "he", "hi", "hr", "hu", "id", "it", "ja", "ko", "lt", "lv", "ms", "nb", "nl", "pl", "pt", "ro",
    "ru", "sk", "sl", "sr", "sv", "th", "tr", "uk", "vi", "zh"
] as const;

let languageIndex: Map<string, string> | null = null;

/** Every name a language is called by in the detector's languages and its own,
 *  folded, to its code: "ingles", "english", "anglais" are all `en`. */
function languages(): Map<string, string> {
    if (languageIndex) return languageIndex;
    const index = new Map<string, string>();
    const namers = [...Object.keys(INTENT_WORDS), "fr", "de", "it", "pt"].map(
        (locale) => new Intl.DisplayNames([locale], { type: "language" })
    );
    for (const code of LANGUAGE_CODES) {
        const own = new Intl.DisplayNames([code], { type: "language" });
        for (const namer of [...namers, own]) {
            const name = namer.of(code);
            if (name) index.set(fold(name), code);
        }
    }
    // Names people use that the platform spells otherwise.
    for (const [name, code] of [
        ["castellano", "es"],
        ["chino", "zh"],
        ["chinese", "zh"],
        ["mandarin", "zh"],
        ["norwegian", "nb"],
        ["noruego", "nb"],
        ["persian", "fa"],
        ["farsi", "fa"]
    ] as const) {
        index.set(name, code);
    }
    languageIndex = index;
    return index;
}

/** The code of a language named in a question, or null when it names none. */
export function languageCode(name: string): string | null {
    return languages().get(fold(name)) ?? null;
}

/** The detector's languages for a reader: theirs first, then English. */
function wordsFor(locale: string): IntentWords[] {
    const own = locale.split("-")[0]?.toLowerCase() ?? "en";
    const order = [own, ...Object.keys(INTENT_WORDS).filter((code) => code !== own)];
    return order.map((code) => INTENT_WORDS[code]).filter((words): words is IntentWords => !!words);
}

function translation(original: string, folded: string, words: IntentWords): DetectedIntent | null | "refused" {
    for (const pattern of words.translateTo) {
        const match = pattern.exec(folded);
        const lang = match?.groups?.lang;
        if (!match || !lang) continue;
        const code = languageCode(lang);
        if (!code) continue;
        const text = textOf(original, match.groups?.text ?? "", words);
        if (text === "refused") return "refused";
        if (text) return { kind: "translate", text, to: code };
    }
    for (const pattern of words.translate) {
        const match = pattern.exec(folded);
        if (!match) continue;
        const text = textOf(original, match.groups?.text ?? "", words);
        if (text === "refused") return "refused";
        // "translate X to Y" where Y is not a language: not ours to read.
        if (text && !/ (?:to|into|al|a) [a-z]+$/.test(fold(text))) return { kind: "translate", text, to: null };
        if (text) return "refused";
    }
    return null;
}

/**
 * The text to translate, in the person's own spelling (accents and case kept),
 * or "refused" when it points back at the conversation or is about code.
 */
function textOf(original: string, captured: string, words: IntentWords): string | null | "refused" {
    if (!captured) return null;
    if (words.deictic.test(captured) || words.code.test(captured)) return "refused";
    const text = unquote(originalSpan(original, captured));
    if (!text || text.length > INTENT_TRANSLATE_MAX) return "refused";
    return text;
}

function weather(original: string, folded: string, words: IntentWords): DetectedIntent | null {
    for (const pattern of words.weather) {
        const place = pattern.exec(folded)?.groups?.place?.trim();
        if (!place || place.length > 80 || /\d/.test(place) || place.split(" ").length > 5) continue;
        if (words.deictic.test(place)) continue;
        const span = originalSpan(original, place);
        return { kind: "weather", place: span };
    }
    return null;
}

/** What shape a worked-out calculation is drawn as, or null when the answer
 *  is not one a person asking a chat would want from the calculator alone. */
function shapeOf(result: core.Calculation, question: string): CalcShape | null {
    if (result.unavailable) return null;
    if (result.source) return "conversion";
    if (result.time) {
        if (result.time.show === "time") return "time";
        // "tomorrow" alone is as likely an answer to a question as a question.
        return /\d|[+-]/.test(question) || question.split(" ").length >= 2 ? "date" : null;
    }
    if (result.unit && /^(?:d|h|min|s|wk|mo|y|ms)$/.test(result.unit)) return "date";
    // A plain number counts only as the answer to arithmetic that was written out.
    if (/\d/.test(question) && /\d\s*(?:[-+*/^×÷x]|%)|\b(?:of|de|sqrt|raiz)\b|\d\s*%\s*\d/.test(question)) {
        return "calculator";
    }
    return null;
}

function calc(folded: string, words: IntentWords, context: DetectContext): Detection {
    const candidates = new Set<string>([folded]);
    for (const pattern of words.calcLead) {
        const rest = pattern.exec(folded)?.groups?.rest;
        if (!rest) continue;
        let rewritten = rest;
        for (const [find, replace] of words.calcRewrite) rewritten = rewritten.replace(find, replace);
        candidates.add(rest);
        candidates.add(rewritten);
    }
    for (const candidate of [...candidates]) {
        let rewritten = candidate;
        for (const [find, replace] of words.calcRewrite.slice(1)) rewritten = rewritten.replace(find, replace);
        candidates.add(rewritten);
    }
    for (const expression of candidates) {
        let result: core.Calculation | null;
        try {
            result = core.calculation(expression, {
                now: context.now,
                timeZone: context.timeZone,
                locale: context.locale,
                rates: context.rates ?? null
            });
        } catch {
            result = null;
        }
        if (!result) continue;
        if (result.unavailable === "rates") {
            if (context.rates === undefined) return { tier: 1, needsRates: true };
            continue;
        }
        const shape = shapeOf(result, expression);
        if (shape) return { tier: 1, intent: { kind: "calc", shape, expression, result } };
    }
    return null;
}

/**
 * Reads one question. Tier 1 is answered here with no model; tier 2 goes to
 * the light model with one tool; null is left to the full turn.
 */
export function detectIntent(question: string, context: DetectContext): Detection {
    const original = question.trim();
    if (!original || original.length > INTENT_QUESTION_MAX || original.includes("\n")) return null;
    const folded = fold(original);
    if (!folded) return null;
    const languagesRead = wordsFor(context.locale);
    for (const words of languagesRead) {
        const found = translation(original, folded, words);
        if (found === "refused") return null;
        if (found) return { tier: 1, intent: found };
    }
    for (const words of languagesRead) {
        const found = weather(original, folded, words);
        if (found) return { tier: 1, intent: found };
    }
    for (const words of languagesRead) {
        const found = calc(folded, words, context);
        if (found) return found;
    }
    if (folded.split(" ").length > LIGHT_WORDS_MAX) return null;
    for (const words of languagesRead) {
        if (words.code.test(folded) || POINTING.test(folded)) return null;
    }
    return languagesRead.some((words) => words.cues.test(folded)) ? { tier: 2 } : null;
}

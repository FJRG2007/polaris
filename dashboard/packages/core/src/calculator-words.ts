/**
 * The words the calculator in Polaris search understands, by language: "of" in
 * "15% of 200", "in" in "5 km in mi", "tomorrow", "next friday", the names of
 * units, currencies, months and places. None of them is written in the parser;
 * each language's live in `messages/<locale>/calculator.json`, so a language is
 * a file, and the parser only ever sees what a word means.
 *
 * As in SoulverCore (github.com/soulverteam/SoulverCore: "non-English languages
 * are additive"), English is read in every locale - people type English
 * anywhere - and the reader's language is read on top of it.
 *
 * An app or plugin adds words of its own with `registerCalculatorWords`, from
 * its own locale files: words only, for meanings that already exist, so a pack
 * can never add behavior, only another way to say something.
 */

import { z } from "zod";
import * as detect from "./i18n/detect.js";
import * as packs from "./messages/calculator.js";
import { LOCALES, SOURCE_LOCALE, type Locale } from "./i18n/locales.js";

/** What a word does in a sum or a conversion. Each is a role the parser asks
 *  about; every locale file names the words for every one of them. */
export const CALCULATOR_KEYWORDS = [
    "percentOf", "percentOn", "percentOff", "convert", "is", "what", "article", "the", "asShare", "changeTo",
    "roundTo", "rounded", "nearest", "decimals", "fraction", "squareRootOf", "cubeRootOf", "squarePrefix",
    "cubicPrefix", "squareSuffix", "cubicSuffix", "base", "connector"
] as const;

/** What a word does in a time or date question. */
export const TIME_KEYWORDS = [
    "timeAt", "timeSuffix", "diff", "diffWith", "diffAnd", "clockTo", "until", "since", "between", "and",
    "inFuture", "agoBefore", "agoAfter", "fromNow", "one", "now", "noon", "midnight", "next", "last", "this",
    "nextAfter", "lastAfter", "article", "dateJoin", "ordinal"
] as const;

/** The operators a word can stand for; "mod" is the remainder, written "%". */
export const CALCULATOR_OPERATORS = ["+", "-", "*", "/", "mod", "^"] as const;

export type CalculatorKeyword = (typeof CALCULATOR_KEYWORDS)[number];
export type TimeKeyword = (typeof TIME_KEYWORDS)[number];
export type CalculatorOperator = (typeof CALCULATOR_OPERATORS)[number];

/** A word or a phrase as somebody types it: short, one line, no markup. */
const word = z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\p{Cc}<>]+$/u);
const words = z.array(word).max(200);
const keyed = <K extends string>(keys: readonly K[]) => z.object(Object.fromEntries(keys.map((key) => [key, words])) as Record<K, typeof words>).strict();
const keyedPartial = <K extends string>(keys: readonly K[]) =>
    z.object(Object.fromEntries(keys.map((key) => [key, words.optional()])) as Record<K, z.ZodOptional<typeof words>>).strict();

/** The parts of a file that map a value (a weekday, a unit id, a zone) to its words. */
const records = {
    days: z.record(z.string().regex(/^-?[0-7]$/), words),
    holidays: z.record(z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/), words),
    weekdays: z.record(z.string().regex(/^[0-6]$/), words),
    months: z.record(z.string().regex(/^([1-9]|1[0-2])$/), words),
    roundingSteps: z.record(z.string().regex(/^\d+(\.\d+)?$/), words),
    bases: z.record(z.string().regex(/^([2-9]|[12]\d|3[0-6])$/), words),
    currencies: z.record(z.string().regex(/^[A-Z]{3,5}$/), words),
    units: z.record(z.string().min(1).max(12), words),
    places: z.record(z.string().regex(/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/), words)
};

/** One language's words, as its `calculator.json` holds them. */
export const calculatorWordsSchema = z
    .object({
        operators: keyed(CALCULATOR_OPERATORS),
        percent: words,
        keywords: keyed(CALCULATOR_KEYWORDS),
        time: keyed(TIME_KEYWORDS),
        ...records
    })
    .strict();

export type CalculatorWords = z.infer<typeof calculatorWordsSchema>;

/** What an app or plugin may add for one language: any part of a file. Written
 *  out rather than derived, so it reads the same under every zod major. */
export const calculatorWordsPackSchema = z
    .object({
        operators: keyedPartial(CALCULATOR_OPERATORS).optional(),
        percent: words.optional(),
        keywords: keyedPartial(CALCULATOR_KEYWORDS).optional(),
        time: keyedPartial(TIME_KEYWORDS).optional(),
        days: records.days.optional(),
        holidays: records.holidays.optional(),
        weekdays: records.weekdays.optional(),
        months: records.months.optional(),
        roundingSteps: records.roundingSteps.optional(),
        bases: records.bases.optional(),
        currencies: records.currencies.optional(),
        units: records.units.optional(),
        places: records.places.optional()
    })
    .strict();
export type CalculatorWordsPack = z.infer<typeof calculatorWordsPackSchema>;

/** What a phrase means once it is read: an operator, the percent sign, and/or keyword roles. */
export interface PhraseMeaning {
    readonly op?: "+" | "-" | "*" | "/" | "%" | "^";
    readonly percent?: true;
    readonly keys: ReadonlySet<CalculatorKeyword>;
}

/** The words of the languages one reader is read in, ready for the parser. */
export interface CalculatorVocabulary {
    /** The locales it was built from, for caching. */
    readonly id: string;
    /** Every operator, percent and keyword phrase, normalized ("square root of"). */
    readonly phrases: ReadonlyMap<string, PhraseMeaning>;
    /** Matches the longest phrase at the start of a string, whole words only. */
    readonly phraseAt: RegExp;
    readonly currencies: ReadonlyMap<string, string>;
    /** Matches the longest currency name at the start of a string, whole words only. */
    readonly currencyAt: RegExp;
    /** Unit words by name: unit id ("km") by "kilómetros". */
    readonly units: ReadonlyMap<string, string>;
    readonly bases: ReadonlyMap<string, number>;
    readonly roundingSteps: ReadonlyMap<string, number>;
    readonly time: Readonly<Record<TimeKeyword, readonly string[]>>;
    readonly days: ReadonlyMap<string, number>;
    readonly holidays: ReadonlyMap<string, { readonly month: number; readonly day: number }>;
    readonly weekdays: ReadonlyMap<string, number>;
    readonly months: ReadonlyMap<string, number>;
    readonly places: ReadonlyMap<string, string>;
    /** Words the card shows dimmed, as read past rather than as a value. */
    readonly connectors: ReadonlySet<string>;
}

/** The shipped files, one per locale that has one; `messages/calculator.ts` holds the registry. */
export const CALCULATOR_WORDS: Readonly<Partial<Record<Locale, CalculatorWords>>> = Object.fromEntries(
    LOCALES.flatMap((locale) => (packs.CALCULATOR_PACKS[locale] === undefined ? [] : [[locale, calculatorWordsSchema.parse(packs.CALCULATOR_PACKS[locale])]]))
);

/** Lowercase, single-spaced, composed: how a phrase is compared. */
export function normalizeWord(text: string): string {
    return text.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

/** The same phrase without accents, as people type it on a keyboard that has none: "mañana" as "manana". */
export function foldAccents(text: string): string {
    return text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
}

/** A phrase and its accent-free spelling. */
const spellings = (text: string): string[] => {
    const normal = normalizeWord(text);
    const folded = foldAccents(normal);
    return folded === normal ? [normal] : [normal, folded];
};

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A regex alternation of phrases, longest first, spaces matching any run of spaces. */
export function alternation(phrases: Iterable<string>): string {
    const sorted = [...new Set(phrases)].filter((phrase) => phrase.length > 0).sort((a, b) => b.length - a.length);
    if (sorted.length === 0) return "(?!)";
    return sorted.map((phrase) => escape(phrase).replace(/ /g, "\\s+")).join("|");
}

/** Packs added by apps and plugins, by owner. */
const contributed = new Map<string, Partial<Record<Locale, CalculatorWordsPack>>>();
const built = new Map<string, CalculatorVocabulary>();

/**
 * Add an app's or a plugin's words, read from its own locale files: `packs` is
 * any part of a `calculator.json` per locale. Replaces what `owner` added
 * before. Throws, naming the owner, when a pack is not in that shape.
 */
export function registerCalculatorWords(owner: string, byLocale: Partial<Record<Locale, unknown>>): void {
    const checked: Partial<Record<Locale, CalculatorWordsPack>> = {};
    for (const [locale, pack] of Object.entries(byLocale)) {
        if (!(LOCALES as readonly string[]).includes(locale)) throw new Error(`Calculator words from ${owner}: ${locale} is not a Polaris locale.`);
        const parsed = calculatorWordsPackSchema.safeParse(pack);
        if (!parsed.success) throw new Error(`Calculator words from ${owner} (${locale}) are not in the expected shape: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
        checked[locale as Locale] = parsed.data;
    }
    contributed.set(owner, checked);
    built.clear();
}

/** Take back everything `owner` added. */
export function unregisterCalculatorWords(owner: string): void {
    if (contributed.delete(owner)) built.clear();
}

/**
 * The locales one reader is read in: English always, and each locale `tags`
 * names that Polaris has words for ("es-MX" and "ca" read Spanish). With no tag
 * at all - a caller that does not know its reader - every language Polaris ships.
 */
export function calculatorLocales(tags: readonly (string | null | undefined)[] = []): Locale[] {
    const known = tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0);
    if (known.length === 0) return [...LOCALES];
    const out = new Set<Locale>([SOURCE_LOCALE]);
    for (const tag of known) {
        const locale = detect.matchLocale(tag);
        if (locale) out.add(locale);
    }
    return LOCALES.filter((locale) => out.has(locale));
}

/** The vocabulary for a reader whose locale (and region's locale) are `tags`; see `calculatorLocales`. */
export function calculatorVocabulary(tags: readonly (string | null | undefined)[] = []): CalculatorVocabulary {
    const locales = calculatorLocales(tags);
    const id = locales.join("+");
    const cached = built.get(id);
    if (cached) return cached;
    const sources: CalculatorWordsPack[] = locales.flatMap((locale) => [
        ...(CALCULATOR_WORDS[locale] ? [CALCULATOR_WORDS[locale]!] : []),
        ...[...contributed.values()].flatMap((pack) => (pack[locale] ? [pack[locale]!] : []))
    ]);
    const vocabulary = compile(id, sources);
    built.set(id, vocabulary);
    return vocabulary;
}

function compile(id: string, sources: readonly CalculatorWordsPack[]): CalculatorVocabulary {
    const phrases = new Map<string, { op?: PhraseMeaning["op"]; percent?: true; keys: Set<CalculatorKeyword> }>();
    const phrase = (text: string) => {
        let meaning = phrases.get(text);
        if (!meaning) phrases.set(text, (meaning = { keys: new Set() }));
        return meaning;
    };
    const time = Object.fromEntries(TIME_KEYWORDS.map((key) => [key, [] as string[]])) as Record<TimeKeyword, string[]>;
    const maps = {
        currencies: new Map<string, string>(),
        units: new Map<string, string>(),
        bases: new Map<string, number>(),
        roundingSteps: new Map<string, number>(),
        days: new Map<string, number>(),
        holidays: new Map<string, { month: number; day: number }>(),
        weekdays: new Map<string, number>(),
        months: new Map<string, number>(),
        places: new Map<string, string>()
    };
    const connectors = new Set<string>();
    // The first language to name a word keeps it: English, then the reader's.
    const add = <V>(map: Map<string, V>, list: readonly (string | undefined)[] | undefined, value: V) => {
        for (const text of list ?? []) if (text) for (const spelling of spellings(text)) if (!map.has(spelling)) map.set(spelling, value);
    };
    for (const source of sources) {
        for (const [op, list] of Object.entries(source.operators ?? {})) {
            for (const text of list ?? []) if (text) for (const spelling of spellings(text)) phrase(spelling).op ??= op === "mod" ? "%" : (op as PhraseMeaning["op"]);
        }
        for (const text of source.percent ?? []) if (text) for (const spelling of spellings(text)) phrase(spelling).percent = true;
        for (const [key, list] of Object.entries(source.keywords ?? {})) {
            for (const text of list ?? []) {
                if (!text) continue;
                for (const spelling of spellings(text)) {
                    if (key === "connector") connectors.add(spelling);
                    else phrase(spelling).keys.add(key as CalculatorKeyword);
                }
            }
        }
        for (const [key, list] of Object.entries(source.time ?? {})) {
            for (const text of list ?? []) if (text) time[key as TimeKeyword].push(...spellings(text));
        }
        for (const [code, list] of Object.entries(source.currencies ?? {})) add(maps.currencies, list, code);
        for (const [unit, list] of Object.entries(source.units ?? {})) add(maps.units, list, unit);
        for (const [base, list] of Object.entries(source.bases ?? {})) add(maps.bases, list, Number(base));
        for (const [step, list] of Object.entries(source.roundingSteps ?? {})) add(maps.roundingSteps, list, Number(step));
        for (const [offset, list] of Object.entries(source.days ?? {})) add(maps.days, list, Number(offset));
        for (const [date, list] of Object.entries(source.holidays ?? {})) {
            const [month, day] = date.split("-").map(Number) as [number, number];
            add(maps.holidays, list, { month, day });
        }
        for (const [day, list] of Object.entries(source.weekdays ?? {})) add(maps.weekdays, list, Number(day));
        for (const [month, list] of Object.entries(source.months ?? {})) add(maps.months, list, Number(month));
        for (const [zone, list] of Object.entries(source.places ?? {})) add(maps.places, list, zone);
    }
    const frozenTime = Object.fromEntries(TIME_KEYWORDS.map((key) => [key, [...new Set(time[key])]])) as unknown as Record<TimeKeyword, readonly string[]>;
    return {
        id,
        phrases,
        phraseAt: new RegExp(`^(?:${alternation(phrases.keys())})(?![\\p{L}\\p{N}_])`, "iu"),
        currencyAt: new RegExp(`^(?:${alternation(maps.currencies.keys())})(?![\\p{L}\\p{N}_])`, "iu"),
        ...maps,
        time: frozenTime,
        connectors
    };
}

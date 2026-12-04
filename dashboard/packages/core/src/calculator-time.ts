/**
 * Times and dates in Polaris search's calculator, the way Raycast answers them
 * (manual.raycast.com/calculator): "time in tokyo", "5pm london in madrid",
 * "time diff paris", "days until 25 dec", "today + 3 weeks", "in 4 hours",
 * "tomorrow", "next friday".
 *
 * Pure: the moment it is and the reader's time zone come in as arguments, so
 * the same question at the same moment always has the same answer. Time zones
 * are the platform's (`Intl`), so a daylight-saving change is the platform's to
 * know, not a table here.
 *
 * The words - "until", "ago", "mañana", "el viernes que viene", the months, the
 * weekdays and the names of places - are each language's, in
 * `messages/<locale>/calculator.json` (see `calculator-words.ts`); the patterns
 * below are built from them, so a language is a file and never a regex here.
 */

import * as words from "./calculator-words.js";
import * as units from "./calculator-units.js";

/** Where an answer is a moment: shown as a clock, a date, or both. */
export interface CalculatedTime {
    /** Milliseconds since the epoch. */
    readonly at: number;
    readonly timeZone: string;
    readonly show: "time" | "date" | "datetime";
}

/** What a time question comes to: a moment, or a span in a time unit ("26" days). */
export type TimeAnswer = { readonly time: CalculatedTime } | { readonly value: number; readonly unit: string };

export interface TimeContext {
    readonly now: number;
    /** The reader's own time zone, which a clock with no place is read in. */
    readonly timeZone: string;
    /** Whether "5/12" is a day then a month (most of the world) or a month then a day (the US). */
    readonly monthFirst?: boolean;
    /** The words read (`calculatorVocabulary`); every language Polaris ships when left out. */
    readonly words?: words.CalculatorVocabulary;
}

/** Places by the abbreviations people type, which read the same in every
 *  language; the names of places are each language's. */
const PLACE_CODES: ReadonlyMap<string, string> = new Map(
    (
        [
            ["Europe/London", "ldn", "uk"],
            ["Asia/Dubai", "uae"],
            ["Asia/Hong_Kong", "hk"],
            ["America/Los_Angeles", "la", "sf", "pst", "pdt"],
            ["America/Denver", "mst", "mdt"],
            ["America/Chicago", "cst", "cdt"],
            ["America/Mexico_City", "cdmx"],
            ["America/New_York", "nyc", "ny", "est", "edt"],
            ["UTC", "utc", "gmt", "zulu"],
            ["Europe/Berlin", "cet", "cest"],
            ["Asia/Tokyo", "jst"],
            ["Australia/Sydney", "aest", "aedt"]
        ] as const
    ).flatMap(([zone, ...names]) => names.map((name) => [name, zone] as const))
);

/** A span a date moves by, as the calculator's time unit (`calculator-units`) it is answered in. */
type StepUnit = "min" | "h" | "d" | "wk" | "mo" | "yr";

const STEP_UNITS: ReadonlySet<string> = new Set<StepUnit>(["min", "h", "d", "wk", "mo", "yr"]);
/** Step symbols that are not units of their own. */
const STEP_SYMBOLS: ReadonlyMap<string, StepUnit> = new Map([
    ["w", "wk"],
    ["y", "yr"]
]);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const vocabularyOf = (context: { readonly words?: words.CalculatorVocabulary }): words.CalculatorVocabulary => context.words ?? words.calculatorVocabulary();

/** The span a word names ("weeks", "semanas", "h"), or undefined. */
function stepNamed(name: string, vocabulary: words.CalculatorVocabulary): { unit: StepUnit } | undefined {
    const symbol = STEP_SYMBOLS.get(name);
    if (symbol) return { unit: symbol };
    const unit = units.unitNamed(name, vocabulary.units);
    return unit && STEP_UNITS.has(unit.id) ? { unit: unit.id as StepUnit } : undefined;
}

/** A zone by place name or IANA id ("Tokyo", "Europe/Madrid"), or undefined. */
export function placeZone(name: string, vocabulary: words.CalculatorVocabulary = words.calculatorVocabulary()): string | undefined {
    const key = words.normalizeWord(name);
    const known = PLACE_CODES.get(key) ?? vocabulary.places.get(key);
    if (known) return known;
    if (!/^[a-z]+\/[a-z_\/-]+$/i.test(key)) return undefined;
    try {
        return new Intl.DateTimeFormat("en-US", { timeZone: name.trim() }).resolvedOptions().timeZone;
    } catch {
        return undefined;
    }
}

/** The patterns one vocabulary's words make, built once per vocabulary. */
interface Patterns {
    readonly timeAt: RegExp;
    readonly timeSuffix: RegExp;
    readonly diff: RegExp;
    readonly until: RegExp;
    readonly since: ReadonlySet<string>;
    readonly between: RegExp;
    readonly inFuture: RegExp;
    readonly ago: RegExp;
    readonly agoAfter: ReadonlySet<string>;
    readonly clockTo: ReadonlySet<string>;
    readonly dayFirst: RegExp;
    readonly monthFirst: RegExp;
    readonly monthOnly: RegExp;
    readonly weekday: readonly { readonly pattern: RegExp; readonly which: "next" | "last" | "this" }[];
    readonly noon: ReadonlySet<string>;
    readonly midnight: ReadonlySet<string>;
    readonly now: ReadonlySet<string>;
    readonly one: ReadonlySet<string>;
    readonly leadingArticle: RegExp;
}

const compiled = new WeakMap<words.CalculatorVocabulary, Patterns>();
const WORD = "(\\p{L}+)";

function patternsOf(vocabulary: words.CalculatorVocabulary): Patterns {
    const cached = compiled.get(vocabulary);
    if (cached) return cached;
    const t = vocabulary.time;
    const alt = (list: readonly string[]) => `(?:${words.alternation(list)})`;
    const number = `(\\d+(?:[.,]\\d+)?|${words.alternation(t.one)})`;
    const re = (source: string) => new RegExp(`^${source}$`, "u");
    const ordinal = `(?:${words.alternation(t.ordinal)})?`;
    const join = `(?: ${alt(t.dateJoin)})?`;
    const article = `(?:${alt(t.article)} )?`;
    const patterns: Patterns = {
        timeAt: re(`${alt(t.timeAt)} (.+)`),
        timeSuffix: re(`(.+) ${alt(t.timeSuffix)}`),
        diff: re(`${alt(t.diff)}(?: ${alt(t.diffWith)})? (.+?)(?: ${alt(t.diffAnd)} (.+))?`),
        until: re(`${WORD} (${words.alternation([...t.until, ...t.since])}) (.+)`),
        since: new Set(t.since),
        between: re(`${WORD} ${alt(t.between)} (.+?) ${alt(t.and)} (.+)`),
        inFuture: re(`${alt(t.inFuture)} ${number} ${WORD}`),
        ago: re(`(?:${number} ${WORD} (${words.alternation([...t.agoAfter, ...t.fromNow])})|${alt(t.agoBefore)} ${number} ${WORD})`),
        agoAfter: new Set(t.agoAfter),
        clockTo: new Set(t.clockTo),
        dayFirst: re(`(\\d{1,2})${ordinal}${join} ${WORD}\\.?(?:${join} (\\d{4}))?`),
        monthFirst: re(`${WORD}\\.? (\\d{1,2})${ordinal}(?: (\\d{4}))?`),
        monthOnly: re(`${WORD}(?: (\\d{4}))?`),
        weekday: [
            { pattern: re(`${article}${alt(t.next)} ${WORD}`), which: "next" },
            { pattern: re(`${article}${WORD} ${alt(t.nextAfter)}`), which: "next" },
            { pattern: re(`${article}${alt(t.last)} ${WORD}`), which: "last" },
            { pattern: re(`${article}${WORD} ${alt(t.lastAfter)}`), which: "last" },
            { pattern: re(`${article}${alt(t.this)} ${WORD}`), which: "this" }
        ],
        noon: new Set(t.noon),
        midnight: new Set(t.midnight),
        now: new Set(t.now),
        one: new Set(t.one),
        leadingArticle: new RegExp(`^${alt(t.article)} (?=\\d)`, "u")
    };
    compiled.set(vocabulary, patterns);
    return patterns;
}

interface WallClock {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly hour: number;
    readonly minute: number;
}

const wallFormats = new Map<string, Intl.DateTimeFormat>();

/** The date and clock on a wall in `timeZone` at `at`. */
function wallAt(at: number, timeZone: string): WallClock {
    let format = wallFormats.get(timeZone);
    if (!format) {
        format = new Intl.DateTimeFormat("en-US", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric"
        });
        wallFormats.set(timeZone, format);
    }
    const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, part.value]));
    return {
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hour: Number(parts.hour) % 24,
        minute: Number(parts.minute)
    };
}

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
function offsetAt(at: number, timeZone: string): number {
    const wall = wallAt(at, timeZone);
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    return asUtc - Math.floor(at / MINUTE) * MINUTE;
}

/** The moment a wall in `timeZone` shows this date and clock. */
function momentOf(wall: WallClock, timeZone: string): number {
    const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    const first = guess - offsetAt(guess, timeZone);
    const second = guess - offsetAt(first, timeZone);
    return second;
}

/** "5pm", "5:30 pm", "17:00", "noon", "midnight": hours and minutes, or null. */
function clockOf(text: string, patterns: Patterns): { hour: number; minute: number } | null {
    const word = text.trim().toLowerCase();
    if (patterns.noon.has(word)) return { hour: 12, minute: 0 };
    if (patterns.midnight.has(word)) return { hour: 0, minute: 0 };
    const match = /^(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(word);
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    const meridiem = match[3]?.replace(/\./g, "");
    // A bare "5" is a number, not a clock; "17:00" and "5pm" are clocks.
    if (!meridiem && match[2] === undefined) return null;
    if (minute > 59) return null;
    if (meridiem) {
        if (hour < 1 || hour > 12) return null;
        hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
    } else if (hour > 23) return null;
    return { hour, minute };
}

/** A calendar date ("25 dec", "dec 25 2026", "25 de diciembre", "2026-12-25",
 *  "25/12", "christmas"), with whether a year was given. */
function dateOf(text: string, context: TimeContext): { year?: number; month: number; day: number } | null {
    const vocabulary = vocabularyOf(context);
    const patterns = patternsOf(vocabulary);
    // "el 25 de diciembre" is "25 de diciembre".
    const word = words.normalizeWord(text.replace(/,/g, " ")).replace(patterns.leadingArticle, "");
    const holiday = vocabulary.holidays.get(word);
    if (holiday) return { ...holiday };
    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(word);
    if (match) return valid({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) });
    match = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(word);
    if (match) {
        const [first, second] = [Number(match[1]), Number(match[2])];
        const [month, day] = context.monthFirst ? [first, second] : [second, first];
        return valid({ ...(match[3] ? { year: Number(match[3]) } : {}), month, day });
    }
    const month = (name: string | undefined) => (name === undefined ? undefined : vocabulary.months.get(name));
    match = patterns.dayFirst.exec(word);
    if (match && month(match[2]) !== undefined) {
        return valid({ ...(match[3] ? { year: Number(match[3]) } : {}), month: month(match[2])!, day: Number(match[1]) });
    }
    match = patterns.monthFirst.exec(word);
    if (match && month(match[1]) !== undefined) {
        return valid({ ...(match[3] ? { year: Number(match[3]) } : {}), month: month(match[1])!, day: Number(match[2]) });
    }
    match = patterns.monthOnly.exec(word);
    if (match && month(match[1]) !== undefined) return { ...(match[2] ? { year: Number(match[2]) } : {}), month: month(match[1])!, day: 1 };
    return null;
}

function valid<T extends { year?: number; month: number; day: number }>(date: T): T | null {
    if (date.month < 1 || date.month > 12 || date.day < 1) return null;
    const days = new Date(Date.UTC(date.year ?? 2000, date.month, 0)).getUTCDate();
    return date.day <= days ? date : null;
}

/** A day as a count of days since the epoch, so two days subtract to whole days. */
const dayNumber = (year: number, month: number, day: number): number => Date.UTC(year, month - 1, day) / DAY;

/** The reader's today, as a wall date. */
function today(context: TimeContext): WallClock {
    return wallAt(context.now, context.timeZone);
}

/** A day named relative to today: "tomorrow", "pasado mañana", "next friday",
 *  "el viernes que viene", "last monday", "este jueves" - as days from today,
 *  or null. "next" is the coming one, never today; "this" may be today. */
function dayOffset(text: string, context: TimeContext): number | null {
    const vocabulary = vocabularyOf(context);
    const word = words.normalizeWord(text);
    const relative = vocabulary.days.get(word);
    if (relative !== undefined) return relative;
    const weekday = new Date(Date.UTC(today(context).year, today(context).month - 1, today(context).day)).getUTCDay();
    for (const { pattern, which } of patternsOf(vocabulary).weekday) {
        const match = pattern.exec(word);
        const target = match ? vocabulary.weekdays.get(match[1]!) : undefined;
        if (target === undefined) continue;
        const ahead = (target - weekday + 7) % 7;
        if (which === "this") return ahead;
        if (which === "next") return ahead === 0 ? 7 : ahead;
        const behind = (weekday - target + 7) % 7;
        return -(behind === 0 ? 7 : behind);
    }
    return null;
}

/** Where a date phrase starts from: "now", "today", "tomorrow", a weekday, a date or a clock. */
function startOf(text: string, context: TimeContext): { at: number; show: CalculatedTime["show"] } | null {
    const patterns = patternsOf(vocabularyOf(context));
    const word = words.normalizeWord(text);
    const now = today(context);
    const midnight = (offset: number): number => {
        const day = new Date(Date.UTC(now.year, now.month - 1, now.day + offset));
        return momentOf(
            { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: 0, minute: 0 },
            context.timeZone
        );
    };
    if (patterns.now.has(word)) return { at: context.now, show: "datetime" };
    const offset = dayOffset(word, context);
    if (offset !== null) return { at: midnight(offset), show: "date" };
    const clock = clockOf(word, patterns);
    if (clock) return { at: momentOf({ ...now, ...clock }, context.timeZone), show: "time" };
    const date = dateOf(word, context);
    if (date) {
        return { at: momentOf({ year: date.year ?? now.year, month: date.month, day: date.day, hour: 0, minute: 0 }, context.timeZone), show: "date" };
    }
    return null;
}

/** `at` moved by `count` of `unit`, calendar months and years on the reader's wall. */
function moved(at: number, count: number, unit: string, context: TimeContext): number | null {
    if (unit === "min") return at + count * MINUTE;
    if (unit === "h") return at + count * HOUR;
    if (!Number.isInteger(count)) {
        if (unit === "d") return at + count * DAY;
        if (unit === "wk") return at + count * 7 * DAY;
        return null;
    }
    const wall = wallAt(at, context.timeZone);
    const days = unit === "d" ? count : unit === "wk" ? count * 7 : 0;
    const months = unit === "mo" ? count : unit === "yr" ? count * 12 : 0;
    const target = new Date(Date.UTC(wall.year, wall.month - 1 + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    // "31 jan + 1 month" is the last day of February, as on a calendar.
    const day = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(wall.day, lastDay) + days));
    return momentOf(
        { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: wall.hour, minute: wall.minute },
        context.timeZone
    );
}

const amountOf = (text: string): number => (/^\d/.test(text) ? Number(text.replace(",", ".")) : 1);

/** Steps like "3 weeks", "2 days 4 hours" ("+ 3 weeks - 2 days" handled by the caller). */
function stepOf(text: string, context: TimeContext): { count: number; unit: string } | null {
    const vocabulary = vocabularyOf(context);
    const patterns = patternsOf(vocabulary);
    const match = /^(\d+(?:[.,]\d+)?|\p{L}+)\s*(\p{L}+)$/u.exec(words.normalizeWord(text));
    if (!match || (!/^\d/.test(match[1]!) && !patterns.one.has(match[1]!))) return null;
    const step = stepNamed(match[2]!, vocabulary);
    return step ? { count: amountOf(match[1]!), unit: step.unit } : null;
}

/** The answer to a time or date question, or null when `input` is not one. */
export function timeAnswer(input: string, context: TimeContext): TimeAnswer | null {
    const vocabulary = vocabularyOf(context);
    const patterns = patternsOf(vocabulary);
    const text = words.normalizeWord(input);

    // "time in tokyo", "now in new york", "hora en tokio", "tokyo time".
    let match = patterns.timeAt.exec(text) ?? patterns.timeSuffix.exec(text);
    if (match) {
        const zone = placeZone(match[1]!, vocabulary);
        if (zone) return { time: { at: context.now, timeZone: zone, show: "time" } };
    }

    // "time diff paris", "diff tokyo", "time difference london and tokyo", "diferencia horaria con tokio".
    match = patterns.diff.exec(text);
    if (match) {
        const target = placeZone(match[2] ?? match[1]!, vocabulary);
        const source = match[2] ? placeZone(match[1]!, vocabulary) : context.timeZone;
        if (target && source) {
            return { value: (offsetAt(context.now, target) - offsetAt(context.now, source)) / HOUR, unit: "h" };
        }
    }

    // "5pm london in madrid", "17:00 in tokyo", "9am sf to nyc", "17:00 en tokio".
    const parts = text.split(" ");
    for (let index = 1; index < parts.length - 1; index += 1) {
        if (!patterns.clockTo.has(parts[index]!)) continue;
        const target = placeZone(parts.slice(index + 1).join(" "), vocabulary);
        if (!target) continue;
        for (let split = 1; split <= Math.min(3, index); split += 1) {
            const clock = clockOf(parts.slice(0, split).join(" "), patterns);
            if (!clock) continue;
            const rest = parts.slice(split, index).join(" ");
            const source = rest ? placeZone(rest, vocabulary) : context.timeZone;
            if (!source) continue;
            const wall = wallAt(context.now, source);
            return { time: { at: momentOf({ ...wall, ...clock }, source), timeZone: target, show: "time" } };
        }
    }

    // "days until 25 dec", "weeks since march", "días hasta navidad", "days between 1 jan and 1 mar".
    match = patterns.until.exec(text);
    const between = patterns.between.exec(text);
    if (match || between) {
        const step = stepNamed((between ?? match)![1]!, vocabulary);
        if (step) {
            const since = !between && patterns.since.has(match![2]!);
            const now = today(context);
            const resolve = (phrase: string, past: boolean): number | null => {
                const date = dateOf(phrase, context);
                if (date) {
                    let year = date.year ?? now.year;
                    const target = dayNumber(year, date.month, date.day);
                    const current = dayNumber(now.year, now.month, now.day);
                    // With no year, the next one coming, or the last one gone.
                    if (date.year === undefined && !past && target < current) year += 1;
                    if (date.year === undefined && past && target > current) year -= 1;
                    return momentOf({ year, month: date.month, day: date.day, hour: 0, minute: 0 }, context.timeZone);
                }
                return startOf(phrase, context)?.at ?? null;
            };
            const from = between ? resolve(between[2]!, true) : since ? resolve(match![3]!, true) : context.now;
            const to = between ? resolve(between[3]!, false) : since ? context.now : resolve(match![3]!, false);
            if (from !== null && to !== null) {
                const span = spanBetween(from, to, step.unit, context);
                if (span !== null) return { value: span, unit: step.unit };
            }
        }
    }

    // "in 3 weeks", "time in 4 hours", "3 days ago", "2 weeks from now", "dentro de 3 días", "hace 2 días".
    match = patterns.inFuture.exec(text);
    const ago = patterns.ago.exec(text);
    if (match || ago) {
        const count = match ? amountOf(match[1]!) : amountOf(ago![1] ?? ago![4]!);
        const name = match ? match[2]! : (ago![2] ?? ago![5])!;
        const step = stepNamed(name, vocabulary);
        const backwards = ago !== null && (patterns.agoAfter.has(ago[3] ?? "") || ago[4] !== undefined);
        if (step) {
            const at = moved(context.now, backwards ? -count : count, step.unit, context);
            if (at !== null) return { time: { at, timeZone: context.timeZone, show: step.unit === "min" || step.unit === "h" ? "datetime" : "date" } };
        }
    }

    // "tomorrow", "pasado mañana", "next friday", "el viernes que viene".
    const offset = dayOffset(text, context);
    if (offset !== null) {
        const start = startOf(text, context);
        if (start) return { time: { at: start.at, timeZone: context.timeZone, show: "date" } };
    }

    // "today + 3 weeks", "25 dec - 10 days", "now + 2 hours", "3:45pm + 90 min".
    for (let index = 1; index < text.length; index += 1) {
        if (text[index] !== "+" && text[index] !== "-") continue;
        const start = startOf(text.slice(0, index), context);
        if (!start) continue;
        let at: number | null = start.at;
        let show = start.show;
        for (const piece of text.slice(index).match(/[+-] ?[^+-]+/g) ?? []) {
            const step = stepOf(piece.slice(1), context);
            if (!step || at === null) return null;
            at = moved(at, piece.startsWith("-") ? -step.count : step.count, step.unit, context);
            if (show === "date" && (step.unit === "min" || step.unit === "h")) show = "datetime";
        }
        if (at !== null) return { time: { at, timeZone: context.timeZone, show } };
        return null;
    }
    return null;
}

/** How many `unit` from `from` to `to`: whole calendar days for days and weeks
 *  (so "days until" the day after tomorrow is 2, whatever the clock says). */
function spanBetween(from: number, to: number, unit: string, context: TimeContext): number | null {
    if (unit === "min") return Math.round((to - from) / MINUTE);
    if (unit === "h") return Math.round(((to - from) / HOUR) * 100) / 100;
    const a = wallAt(from, context.timeZone);
    const b = wallAt(to, context.timeZone);
    const days = dayNumber(b.year, b.month, b.day) - dayNumber(a.year, a.month, a.day);
    if (unit === "d") return days;
    if (unit === "wk") return Math.round((days / 7) * 100) / 100;
    const months = (b.year - a.year) * 12 + (b.month - a.month) - (b.day < a.day ? 1 : 0);
    if (unit === "mo") return months;
    return Math.round((months / 12) * 100) / 100;
}

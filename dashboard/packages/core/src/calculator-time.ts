/**
 * Times and dates in Polaris search's calculator, the way Raycast answers them
 * (manual.raycast.com/calculator): "time in tokyo", "5pm london in madrid",
 * "time diff paris", "days until 25 dec", "today + 3 weeks", "in 4 hours".
 *
 * Pure: the moment it is and the reader's time zone come in as arguments, so
 * the same question at the same moment always has the same answer. Time zones
 * are the platform's (`Intl`), so a daylight-saving change is the platform's to
 * know, not a table here.
 */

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
}

/** Places by the names people type, English and Spanish. */
const PLACES: ReadonlyMap<string, string> = new Map(
    (
        [
            ["Europe/London", "london", "londres", "ldn", "uk", "united kingdom", "reino unido", "england", "inglaterra", "manchester", "edinburgh"],
            ["Europe/Dublin", "dublin", "ireland", "irlanda"],
            ["Europe/Lisbon", "lisbon", "lisboa", "portugal", "porto", "oporto"],
            ["Europe/Madrid", "madrid", "spain", "españa", "espana", "barcelona", "valencia", "sevilla", "seville", "bilbao", "malaga", "málaga", "zaragoza"],
            ["Atlantic/Canary", "canarias", "canary islands", "las palmas", "tenerife"],
            ["Europe/Paris", "paris", "parís", "france", "francia", "lyon", "marseille", "marsella"],
            ["Europe/Berlin", "berlin", "berlín", "germany", "alemania", "munich", "múnich", "hamburg", "frankfurt"],
            ["Europe/Amsterdam", "amsterdam", "ámsterdam", "netherlands", "holanda", "países bajos"],
            ["Europe/Brussels", "brussels", "bruselas", "belgium", "bélgica"],
            ["Europe/Zurich", "zurich", "zúrich", "geneva", "ginebra", "switzerland", "suiza"],
            ["Europe/Rome", "rome", "roma", "italy", "italia", "milan", "milán"],
            ["Europe/Vienna", "vienna", "viena", "austria"],
            ["Europe/Prague", "prague", "praga"],
            ["Europe/Warsaw", "warsaw", "varsovia", "poland", "polonia"],
            ["Europe/Stockholm", "stockholm", "estocolmo", "sweden", "suecia"],
            ["Europe/Oslo", "oslo", "norway", "noruega"],
            ["Europe/Copenhagen", "copenhagen", "copenhague", "denmark", "dinamarca"],
            ["Europe/Helsinki", "helsinki", "finland", "finlandia"],
            ["Europe/Athens", "athens", "atenas", "greece", "grecia"],
            ["Europe/Istanbul", "istanbul", "estambul", "turkey", "turquía", "turquia"],
            ["Europe/Kyiv", "kyiv", "kiev", "ukraine", "ucrania"],
            ["Europe/Moscow", "moscow", "moscú", "moscu"],
            ["Africa/Cairo", "cairo", "el cairo", "egypt", "egipto"],
            ["Africa/Lagos", "lagos", "nigeria"],
            ["Africa/Johannesburg", "johannesburg", "johannesburgo", "cape town", "south africa", "sudáfrica"],
            ["Africa/Casablanca", "casablanca", "morocco", "marruecos", "rabat"],
            ["Africa/Nairobi", "nairobi", "kenya"],
            ["Asia/Dubai", "dubai", "dubái", "abu dhabi", "uae"],
            ["Asia/Riyadh", "riyadh", "riad"],
            ["Asia/Jerusalem", "jerusalem", "jerusalén", "tel aviv", "israel"],
            ["Asia/Tehran", "tehran", "teherán"],
            ["Asia/Karachi", "karachi", "pakistan"],
            ["Asia/Kolkata", "india", "mumbai", "bombay", "delhi", "new delhi", "nueva delhi", "bangalore", "bengaluru", "kolkata", "chennai"],
            ["Asia/Kathmandu", "kathmandu", "nepal"],
            ["Asia/Dhaka", "dhaka", "bangladesh"],
            ["Asia/Bangkok", "bangkok", "thailand", "tailandia"],
            ["Asia/Ho_Chi_Minh", "ho chi minh", "saigon", "hanoi", "vietnam"],
            ["Asia/Jakarta", "jakarta", "yakarta", "indonesia"],
            ["Asia/Singapore", "singapore", "singapur"],
            ["Asia/Kuala_Lumpur", "kuala lumpur", "malaysia", "malasia"],
            ["Asia/Manila", "manila", "philippines", "filipinas"],
            ["Asia/Hong_Kong", "hong kong", "hk"],
            ["Asia/Shanghai", "shanghai", "beijing", "pekín", "pekin", "china", "shenzhen", "guangzhou"],
            ["Asia/Taipei", "taipei", "taiwan", "taiwán"],
            ["Asia/Seoul", "seoul", "seúl", "seul", "korea", "south korea", "corea"],
            ["Asia/Tokyo", "tokyo", "tokio", "japan", "japón", "japon", "osaka", "kyoto"],
            ["Australia/Perth", "perth"],
            ["Australia/Adelaide", "adelaide"],
            ["Australia/Brisbane", "brisbane"],
            ["Australia/Sydney", "sydney", "sídney", "sidney", "australia", "canberra"],
            ["Australia/Melbourne", "melbourne"],
            ["Pacific/Auckland", "auckland", "wellington", "new zealand", "nueva zelanda"],
            ["Pacific/Honolulu", "honolulu", "hawaii", "hawái"],
            ["America/Anchorage", "anchorage", "alaska"],
            ["America/Los_Angeles", "los angeles", "los ángeles", "la", "san francisco", "sf", "seattle", "portland", "las vegas", "san diego", "pst", "pdt", "pacific"],
            ["America/Vancouver", "vancouver"],
            ["America/Denver", "denver", "salt lake city", "mst", "mdt", "mountain"],
            ["America/Phoenix", "phoenix", "arizona"],
            ["America/Chicago", "chicago", "houston", "dallas", "austin", "cst", "cdt", "central"],
            ["America/Mexico_City", "mexico city", "ciudad de méxico", "ciudad de mexico", "cdmx", "mexico", "méxico", "guadalajara", "monterrey"],
            ["America/New_York", "new york", "nueva york", "nyc", "ny", "boston", "washington", "miami", "atlanta", "philadelphia", "est", "edt", "eastern"],
            ["America/Toronto", "toronto", "montreal", "ottawa"],
            ["America/Havana", "havana", "la habana", "cuba"],
            ["America/Bogota", "bogota", "bogotá", "colombia", "medellín", "medellin"],
            ["America/Lima", "lima", "peru", "perú"],
            ["America/Caracas", "caracas", "venezuela"],
            ["America/Santiago", "santiago", "santiago de chile", "chile"],
            ["America/Argentina/Buenos_Aires", "buenos aires", "argentina"],
            ["America/Montevideo", "montevideo", "uruguay"],
            ["America/Sao_Paulo", "são paulo", "sao paulo", "rio de janeiro", "brazil", "brasil"],
            ["UTC", "utc", "gmt", "zulu"],
            ["Europe/Berlin", "cet", "cest"],
            ["Asia/Tokyo", "jst"],
            ["Australia/Sydney", "aest", "aedt"]
        ] as const
    ).flatMap(([zone, ...names]) => names.map((name) => [name, zone] as const))
);

const MONTHS: ReadonlyMap<string, number> = new Map(
    (
        [
            [1, "jan", "january", "ene", "enero"],
            [2, "feb", "february", "febrero"],
            [3, "mar", "march", "marzo"],
            [4, "apr", "april", "abr", "abril"],
            [5, "may", "mayo"],
            [6, "jun", "june", "junio"],
            [7, "jul", "july", "julio"],
            [8, "aug", "august", "ago", "agosto"],
            [9, "sep", "sept", "september", "septiembre", "setiembre"],
            [10, "oct", "october", "octubre"],
            [11, "nov", "november", "noviembre"],
            [12, "dec", "december", "dic", "diciembre"]
        ] as const
    ).flatMap(([month, ...names]) => names.map((name) => [name, month] as const))
);

/** The spans a date moves by, each as a calendar step or a fixed length. */
const STEPS: ReadonlyMap<string, { readonly unit: "minute" | "hour" | "day" | "week" | "month" | "year" }> = new Map(
    (
        [
            ["minute", "min", "mins", "minute", "minutes", "minuto", "minutos"],
            ["hour", "h", "hr", "hrs", "hour", "hours", "hora", "horas"],
            ["day", "d", "day", "days", "dia", "dias", "día", "días"],
            ["week", "w", "wk", "wks", "week", "weeks", "semana", "semanas"],
            ["month", "mo", "month", "months", "mes", "meses"],
            ["year", "y", "yr", "yrs", "year", "years", "año", "años"]
        ] as const
    ).flatMap(([unit, ...names]) => names.map((name) => [name, { unit }] as const))
);

/** The unit symbol (`calculator-units`) a counted span is answered in. */
const SPAN_UNITS: Readonly<Record<string, string>> = { minute: "min", hour: "h", day: "d", week: "wk", month: "mo", year: "yr" };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A zone by place name or IANA id ("Tokyo", "Europe/Madrid"), or undefined. */
export function placeZone(name: string): string | undefined {
    const key = name.trim().toLowerCase().replace(/\s+/g, " ");
    const known = PLACES.get(key);
    if (known) return known;
    if (!/^[a-z]+\/[a-z_\/-]+$/i.test(key)) return undefined;
    try {
        return new Intl.DateTimeFormat("en-US", { timeZone: name.trim() }).resolvedOptions().timeZone;
    } catch {
        return undefined;
    }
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
function clockOf(text: string): { hour: number; minute: number } | null {
    const word = text.trim().toLowerCase();
    if (word === "noon" || word === "mediodía" || word === "mediodia") return { hour: 12, minute: 0 };
    if (word === "midnight" || word === "medianoche") return { hour: 0, minute: 0 };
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
 *  "25/12"), with whether a year was given. */
function dateOf(text: string, context: TimeContext): { year?: number; month: number; day: number } | null {
    const word = text.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
    if (word === "christmas" || word === "navidad") return { month: 12, day: 25 };
    if (word === "new year" || word === "new year's day" || word === "año nuevo") return { month: 1, day: 1 };
    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(word);
    if (match) return valid({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) });
    match = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(word);
    if (match) {
        const [first, second] = [Number(match[1]), Number(match[2])];
        const [month, day] = context.monthFirst ? [first, second] : [second, first];
        return valid({ ...(match[3] ? { year: Number(match[3]) } : {}), month, day });
    }
    match = /^(\d{1,2})(?:st|nd|rd|th)?(?: de)? ([a-zñé]+)\.?(?:(?: de)? (\d{4}))?$/.exec(word);
    if (match && MONTHS.has(match[2]!)) {
        return valid({ ...(match[3] ? { year: Number(match[3]) } : {}), month: MONTHS.get(match[2]!)!, day: Number(match[1]) });
    }
    match = /^([a-zñé]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(word);
    if (match && MONTHS.has(match[1]!)) {
        return valid({ ...(match[3] ? { year: Number(match[3]) } : {}), month: MONTHS.get(match[1]!)!, day: Number(match[2]) });
    }
    match = /^([a-zñé]+)(?: (\d{4}))?$/.exec(word);
    if (match && MONTHS.has(match[1]!)) return { ...(match[2] ? { year: Number(match[2]) } : {}), month: MONTHS.get(match[1]!)!, day: 1 };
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

/** Where a date phrase starts from: "now", "today", "tomorrow", a date or a clock. */
function startOf(text: string, context: TimeContext): { at: number; show: CalculatedTime["show"] } | null {
    const word = text.trim().toLowerCase();
    const now = today(context);
    const midnight = (offset: number): number => {
        const day = new Date(Date.UTC(now.year, now.month - 1, now.day + offset));
        return momentOf(
            { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: 0, minute: 0 },
            context.timeZone
        );
    };
    if (word === "now" || word === "ahora") return { at: context.now, show: "datetime" };
    if (word === "today" || word === "hoy") return { at: midnight(0), show: "date" };
    if (word === "tomorrow" || word === "mañana" || word === "manana") return { at: midnight(1), show: "date" };
    if (word === "yesterday" || word === "ayer") return { at: midnight(-1), show: "date" };
    const clock = clockOf(word);
    if (clock) return { at: momentOf({ ...now, ...clock }, context.timeZone), show: "time" };
    const date = dateOf(word, context);
    if (date) {
        return { at: momentOf({ year: date.year ?? now.year, month: date.month, day: date.day, hour: 0, minute: 0 }, context.timeZone), show: "date" };
    }
    return null;
}

/** `at` moved by `count` of `unit`, calendar months and years on the reader's wall. */
function moved(at: number, count: number, unit: string, context: TimeContext): number | null {
    if (unit === "minute") return at + count * MINUTE;
    if (unit === "hour") return at + count * HOUR;
    if (!Number.isInteger(count)) {
        if (unit === "day") return at + count * DAY;
        if (unit === "week") return at + count * 7 * DAY;
        return null;
    }
    const wall = wallAt(at, context.timeZone);
    const days = unit === "day" ? count : unit === "week" ? count * 7 : 0;
    const months = unit === "month" ? count : unit === "year" ? count * 12 : 0;
    const target = new Date(Date.UTC(wall.year, wall.month - 1 + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    // "31 jan + 1 month" is the last day of February, as on a calendar.
    const day = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(wall.day, lastDay) + days));
    return momentOf(
        { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: wall.hour, minute: wall.minute },
        context.timeZone
    );
}

const NUMBER = "(\\d+(?:[.,]\\d+)?|a|an|one|un|una)";
const amountOf = (text: string): number => (/^\d/.test(text) ? Number(text.replace(",", ".")) : 1);

/** Steps like "3 weeks", "2 days 4 hours" ("+ 3 weeks - 2 days" handled by the caller). */
function stepOf(text: string): { count: number; unit: string } | null {
    const match = new RegExp(`^${NUMBER}\\s*([a-zñí]+)$`).exec(text.trim().toLowerCase());
    if (!match) return null;
    const step = STEPS.get(match[2]!);
    return step ? { count: amountOf(match[1]!), unit: step.unit } : null;
}

/** The answer to a time or date question, or null when `input` is not one. */
export function timeAnswer(input: string, context: TimeContext): TimeAnswer | null {
    const text = input.trim().toLowerCase().replace(/\s+/g, " ");

    // "time in tokyo", "now in new york", "hora en tokio", "tokyo time".
    let match = /^(?:(?:what )?time|now|current time|hora|la hora|qué hora es|que hora es)(?: is it)? (?:in|en) (.+)$/.exec(text) ?? /^(.+) time$/.exec(text);
    if (match) {
        const zone = placeZone(match[1]!);
        if (zone) return { time: { at: context.now, timeZone: zone, show: "time" } };
    }

    // "time diff paris", "diff tokyo", "time difference london and tokyo".
    match = /^(?:time )?(?:diff|difference|diferencia(?: horaria)?)(?: (?:with|to|con|en))? (.+?)(?: (?:and|to|y|from|desde) (.+))?$/.exec(text);
    if (match) {
        const target = placeZone(match[2] ?? match[1]!);
        const source = match[2] ? placeZone(match[1]!) : context.timeZone;
        if (target && source) {
            return { value: (offsetAt(context.now, target) - offsetAt(context.now, source)) / HOUR, unit: "h" };
        }
    }

    // "5pm london in madrid", "17:00 in tokyo", "9am sf to nyc".
    const words = text.split(" ");
    for (let index = 1; index < words.length - 1; index += 1) {
        if (!["in", "to", "en", "a"].includes(words[index]!)) continue;
        const target = placeZone(words.slice(index + 1).join(" "));
        if (!target) continue;
        for (let split = 1; split <= Math.min(3, index); split += 1) {
            const clock = clockOf(words.slice(0, split).join(" "));
            if (!clock) continue;
            const rest = words.slice(split, index).join(" ");
            const source = rest ? placeZone(rest) : context.timeZone;
            if (!source) continue;
            const wall = wallAt(context.now, source);
            return { time: { at: momentOf({ ...wall, ...clock }, source), timeZone: target, show: "time" } };
        }
    }

    // "days until 25 dec", "weeks since march", "días hasta navidad", "days between 1 jan and 1 mar".
    match = /^([a-zíñ]+) (?:until|till|til|to|left until|hasta|para|since|from|desde) (.+)$/.exec(text);
    const between = /^([a-zíñ]+) (?:between|entre) (.+?) (?:and|y) (.+)$/.exec(text);
    if (match || between) {
        const step = STEPS.get((between ?? match)![1]!);
        if (step) {
            const since = !between && /^(?:[a-zíñ]+) (?:since|from|desde) /.test(text);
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
            const from = between ? resolve(between[2]!, true) : since ? resolve(match![2]!, true) : context.now;
            const to = between ? resolve(between[3]!, false) : since ? context.now : resolve(match![2]!, false);
            if (from !== null && to !== null) {
                const span = spanBetween(from, to, step.unit, context);
                if (span !== null) return { value: span, unit: SPAN_UNITS[step.unit]! };
            }
        }
    }

    // "in 3 weeks", "time in 4 hours", "3 days ago", "2 weeks from now", "dentro de 3 días", "hace 2 días".
    match = new RegExp(`^(?:time |hora )?(?:in|dentro de|en) ${NUMBER} ([a-zíñ]+)$`).exec(text);
    const ago = new RegExp(`^(?:${NUMBER} ([a-zíñ]+) (ago|from now|from today|later)|hace ${NUMBER} ([a-zíñ]+))$`).exec(text);
    if (match || ago) {
        const count = match ? amountOf(match[1]!) : amountOf(ago![1] ?? ago![4]!);
        const name = match ? match[2]! : (ago![2] ?? ago![5])!;
        const step = STEPS.get(name);
        const backwards = ago !== null && (ago[3] === "ago" || ago[4] !== undefined);
        if (step) {
            const at = moved(context.now, backwards ? -count : count, step.unit, context);
            if (at !== null) return { time: { at, timeZone: context.timeZone, show: step.unit === "minute" || step.unit === "hour" ? "datetime" : "date" } };
        }
    }

    // "today + 3 weeks", "25 dec - 10 days", "now + 2 hours", "3:45pm + 90 min".
    for (let index = 1; index < text.length; index += 1) {
        if (text[index] !== "+" && text[index] !== "-") continue;
        const start = startOf(text.slice(0, index), context);
        if (!start) continue;
        let at: number | null = start.at;
        let show = start.show;
        for (const piece of text.slice(index).match(/[+-] ?[^+-]+/g) ?? []) {
            const step = stepOf(piece.slice(1));
            if (!step || at === null) return null;
            at = moved(at, piece.startsWith("-") ? -step.count : step.count, step.unit, context);
            if (show === "date" && (step.unit === "minute" || step.unit === "hour")) show = "datetime";
        }
        if (at !== null) return { time: { at, timeZone: context.timeZone, show } };
        return null;
    }
    return null;
}

/** How many `unit` from `from` to `to`: whole calendar days for days and weeks
 *  (so "days until" the day after tomorrow is 2, whatever the clock says). */
function spanBetween(from: number, to: number, unit: string, context: TimeContext): number | null {
    if (unit === "minute") return Math.round((to - from) / MINUTE);
    if (unit === "hour") return Math.round(((to - from) / HOUR) * 100) / 100;
    const a = wallAt(from, context.timeZone);
    const b = wallAt(to, context.timeZone);
    const days = dayNumber(b.year, b.month, b.day) - dayNumber(a.year, a.month, a.day);
    if (unit === "day") return days;
    if (unit === "week") return Math.round((days / 7) * 100) / 100;
    const months = (b.year - a.year) * 12 + (b.month - a.month) - (b.day < a.day ? 1 : 0);
    if (unit === "month") return months;
    return Math.round((months / 12) * 100) / 100;
}

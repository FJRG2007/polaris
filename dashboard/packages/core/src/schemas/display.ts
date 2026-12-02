/**
 * How dates, times, temperatures and money are written on screen.
 *
 * Two layers decide it: the platform default an operator sets for the whole
 * deployment, and the per-user override on top of it. A user preference holds
 * only the fields that user actually chose, so a field left alone keeps
 * following the platform - which is what lets an operator change the house style
 * once and have it reach everyone who never picked their own.
 *
 * The formatters build the date and the clock by hand instead of leaning on a
 * locale, because the point of the setting is that the order and the width are
 * the user's choice rather than whatever their locale implies. Money still goes
 * through Intl: currency symbols and grouping are not something to reinvent.
 * Numbers and money follow the reader's region rather than the interface
 * language (see `i18n/region.ts`), so "12,50 €" in Spain reads the same in
 * English as in Spanish.
 */

import { z } from "zod";
import { THEME_IDS } from "./themes.js";
import { DEFAULT_LOCALE, LOCALE_INFO, LOCALES, type Locale } from "../i18n/locales.js";
import { AUTOMATIC_REGION, isRegion, numberLocaleFor } from "../i18n/region.js";

export const TEMPERATURE_UNITS = ["c", "f"] as const;
export const DATE_ORDERS = ["dmy", "mdy"] as const;
export const YEAR_FORMATS = ["yyyy", "yy"] as const;
export const CLOCK_FORMATS = ["24h", "12h"] as const;

/** Which day a calendar week is drawn from. The three in real use: most of the
 *  world reads a week as Monday to Sunday, the Americas as Sunday first, and
 *  parts of the Middle East as Saturday first. */
export const WEEK_STARTS = ["sun", "mon", "sat"] as const;

/**
 * The languages the interface is translated into - the locale registry, under
 * the name this schema has always used for it.
 *
 * Only the resolved set carries one: an account's language is its own column
 * (see `resolveDisplayPreferences`), so a stored blob's `language` is never what
 * decides, and a legacy `"en"` in one still reads as English.
 */
export const LANGUAGES = LOCALES;

/**
 * The sizes text is offered at, in pixels, smallest first.
 *
 * A short ladder rather than a free number: every size here has been looked at,
 * and the two ends are the ones somebody actually needs - small enough to fit a
 * dense board on a laptop, large enough to be read without leaning in. 16 is the
 * middle and the default, which is also the browser's own.
 *
 * It is the root size, so the interface is laid out in it rather than only
 * written in it: everything Polaris draws is sized in rem, and a reader who
 * needs larger text needs the row it sits in to grow with it - text that grew
 * inside a box that did not is text that is clipped.
 */
export const TEXT_SIZES = [12, 14, 15, 16, 18, 20, 24] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

/** Whether a number is one of the offered sizes. Anything else - a value from a
 *  hand-made payload, a size dropped in a later release - reads as unset and
 *  follows the layer below. */
export function isTextSize(value: unknown): value is TextSize {
    return typeof value === "number" && (TEXT_SIZES as readonly number[]).includes(value);
}

/**
 * "Wherever this person happens to be", which is what almost everybody wants.
 *
 * The alternative to having this value is storing a zone at sign-up and being
 * wrong the first time somebody travels. Automatic reads the clock of the
 * device the screen is being drawn on, so a laptop taken to another country
 * shows that country's time without anybody being asked anything.
 *
 * It is a value rather than an absent field because the two mean different
 * things: absent is "follow the platform", and the platform's own answer may
 * well be a fixed zone - a company that books everything in one office's time.
 */
export const AUTOMATIC_TIME_ZONE = "auto";

/**
 * Whether a string names a time zone this runtime knows.
 *
 * Asked rather than matched against a list: the list of zones is the runtime's,
 * it changes when the world changes, and a copy of it here would be wrong the
 * year a country renames one. `auto` is the one name that is ours.
 */
export function isTimeZone(value: string): boolean {
    if (value === AUTOMATIC_TIME_ZONE) return true;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

/**
 * The zone to read an account's hours against.
 *
 * `auto` means "whatever device is reading this", which is an answer a browser
 * has and a server does not. Left to fall back on its own, the server used the
 * clock of the machine Polaris runs on - so a status schedule written as
 * midnight opened at midnight somewhere else, while the screen that drew it said
 * "running now" because the browser doing the drawing did have an answer.
 *
 * So the zone the account's own browser reported stands in. Still `auto` when
 * nothing has ever reported one, because inventing a zone would be worse than
 * saying plainly that these are being read on the server's.
 */
export function effectiveTimeZone(chosen: string, reported: string | null | undefined): string {
    if (chosen !== AUTOMATIC_TIME_ZONE) return chosen;
    if (!reported || reported === AUTOMATIC_TIME_ZONE) return AUTOMATIC_TIME_ZONE;
    return isTimeZone(reported) ? reported : AUTOMATIC_TIME_ZONE;
}

export const timeZoneField = z
    .string()
    .trim()
    .refine(isTimeZone, "Not a time zone this server knows");

/** Currencies offered for amounts. Codes are ISO 4217; Intl draws the symbol. */
export const CURRENCIES = [
    { code: "EUR", label: "Euro" },
    { code: "USD", label: "US dollar" },
    { code: "GBP", label: "Pound sterling" },
    { code: "CHF", label: "Swiss franc" },
    { code: "SEK", label: "Swedish krona" },
    { code: "NOK", label: "Norwegian krone" },
    { code: "DKK", label: "Danish krone" },
    { code: "PLN", label: "Polish zloty" },
    { code: "CAD", label: "Canadian dollar" },
    { code: "AUD", label: "Australian dollar" },
    { code: "MXN", label: "Mexican peso" },
    { code: "BRL", label: "Brazilian real" },
    { code: "ARS", label: "Argentine peso" },
    { code: "COP", label: "Colombian peso" },
    { code: "CLP", label: "Chilean peso" },
    { code: "JPY", label: "Japanese yen" },
    { code: "CNY", label: "Chinese yuan" },
    { code: "INR", label: "Indian rupee" }
] as const;

export type CurrencyCode = (typeof CURRENCIES)[number]["code"];

/**
 * A region as it is stored: `auto` or an ISO 3166-1 alpha-2 country, whatever
 * case it arrived in. A country the list no longer has reads as `auto` rather
 * than failing the whole stored blob - every other choice in it still stands.
 */
export const regionField = z
    .preprocess((value) => {
        if (typeof value !== "string") return value;
        const trimmed = value.trim();
        return trimmed.toLowerCase() === AUTOMATIC_REGION ? AUTOMATIC_REGION : trimmed.toUpperCase();
    }, z.string().refine(isRegion, "Not a region Polaris knows"))
    .catch(AUTOMATIC_REGION);

const CURRENCY_CODES = CURRENCIES.map((entry) => entry.code) as [CurrencyCode, ...CurrencyCode[]];

export type TemperatureUnit = (typeof TEMPERATURE_UNITS)[number];
export type DateOrder = (typeof DATE_ORDERS)[number];
export type YearFormat = (typeof YEAR_FORMATS)[number];
export type ClockFormat = (typeof CLOCK_FORMATS)[number];
export type WeekStart = (typeof WEEK_STARTS)[number];
export type Language = Locale;

/** A complete set of choices - what every screen ends up formatting against. */
export const displayPreferencesSchema = z.object({
    temperature: z.enum(TEMPERATURE_UNITS),
    dateOrder: z.enum(DATE_ORDERS),
    yearFormat: z.enum(YEAR_FORMATS),
    clock: z.enum(CLOCK_FORMATS),
    weekStart: z.enum(WEEK_STARTS),
    currency: z.enum(CURRENCY_CODES),
    /** Where numbers and money are written for ("ES" writes "12,50 €"), or
     *  `auto` to work it out from the browser. Separate from the language. */
    region: regionField,
    // "en" is what this held before there was more than one language.
    language: z.preprocess((value) => (value === "en" ? DEFAULT_LOCALE : value), z.enum(LANGUAGES)),
    /** An IANA zone name, or `auto` for the clock of the device in front of the
     *  person. Every time on screen is written in it. */
    timeZone: timeZoneField,
    theme: z.enum(THEME_IDS),
    /** The root text size in pixels, which the whole interface is drawn in. */
    textSize: z.coerce.number().refine(isTextSize, "Not a size Polaris offers")
});

export type DisplayPreferences = z.infer<typeof displayPreferencesSchema>;

/** A user's own choices. Every field is optional: an absent one follows the
 *  platform default rather than pinning today's value. */
export const userDisplayPreferencesSchema = displayPreferencesSchema.partial();

export type UserDisplayPreferences = z.infer<typeof userDisplayPreferencesSchema>;

/** What a deployment formats with until an operator says otherwise. */
export const DISPLAY_DEFAULTS: DisplayPreferences = {
    temperature: "c",
    dateOrder: "mdy",
    yearFormat: "yyyy",
    clock: "24h",
    weekStart: "sun",
    currency: "EUR",
    region: AUTOMATIC_REGION,
    language: DEFAULT_LOCALE,
    timeZone: AUTOMATIC_TIME_ZONE,
    theme: "dark",
    textSize: 16
};

/** Drop the keys that were not chosen, so a spread cannot overwrite a lower
 *  layer with `undefined`. */
function chosen(preferences: UserDisplayPreferences): UserDisplayPreferences {
    return Object.fromEntries(
        Object.entries(preferences).filter(([, value]) => value !== undefined)
    ) as UserDisplayPreferences;
}

/**
 * Built-in defaults, then what the reader's language implies, then the
 * platform's, then the user's own.
 *
 * The language sits under the platform on purpose: an operator who set a house
 * style meant it for everybody, and a Spanish reader on an instance that never
 * chose still gets day-first dates and a week that starts on Monday. English
 * implies nothing, so an English reader's formats are exactly what they were.
 *
 * `locale` is the account's language, which is not a display preference but its
 * own setting; when given it is also what `language` resolves to.
 */
export function resolveDisplayPreferences(
    platform: UserDisplayPreferences | null | undefined,
    user?: UserDisplayPreferences | null,
    locale?: Locale
): DisplayPreferences {
    return {
        ...DISPLAY_DEFAULTS,
        ...(locale ? LOCALE_INFO[locale].formats : {}),
        ...chosen(platform ?? {}),
        ...chosen(user ?? {}),
        ...(locale ? { language: locale } : {})
    };
}

/**
 * Read a stored preference blob. The column holds stringified JSON, so anything
 * unparseable or no longer valid degrades to "chose nothing" - which formats
 * against the layer below instead of failing a page render.
 */
export function parseDisplayPreferences(value: string | null | undefined): UserDisplayPreferences {
    if (!value) return {};
    try {
        const parsed = userDisplayPreferencesSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

/** Serialize choices back to the stored form, keeping only what was chosen. */
export function stringifyDisplayPreferences(preferences: UserDisplayPreferences): string {
    return JSON.stringify(chosen(preferences));
}

/** Weekday names, indexed the way `Date.getDay()` numbers them. */
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const WEEKDAY_SHORT_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * The seven day names in a language, indexed the way `Date.getDay()` numbers
 * them. From Intl rather than a table, so a new language needs no list of its
 * own; in English they are exactly `WEEKDAY_NAMES` and `WEEKDAY_SHORT_NAMES`.
 * Written as the language writes them mid-sentence - Spanish ones are lower case.
 */
export function weekdayNames(locale: string, width: "long" | "short"): string[] {
    const format = new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" });
    // 1 January 2023 was a Sunday, so day zero is getDay() zero.
    return Array.from({ length: 7 }, (_, day) => format.format(new Date(Date.UTC(2023, 0, 1 + day))));
}

/** The `Date.getDay()` index a week begins on, which is what every calendar
 *  header, week grid and "this week" window counts from. */
export function weekStartIndex(weekStart: WeekStart): number {
    if (weekStart === "mon") return 1;
    return weekStart === "sat" ? 6 : 0;
}

/** The seven `getDay()` indexes in the order this week runs, so a header and the
 *  cells under it can never disagree about which column is which day. */
export function weekdayOrder(weekStart: WeekStart): number[] {
    const first = weekStartIndex(weekStart);
    return Array.from({ length: 7 }, (_, offset) => (first + offset) % 7);
}

/** The BCP 47 tag Intl formats with. */
export function localeFor(language: Language): string {
    return language;
}

/** Celsius as the unit asks for it. Readings are stored in Celsius throughout. */
export function toDisplayTemperature(celsius: number, unit: TemperatureUnit): number {
    return unit === "f" ? celsius * 1.8 + 32 : celsius;
}

/** The suffix that goes after a converted reading ("C" or "F"). */
export function temperatureSuffix(unit: TemperatureUnit): string {
    return unit === "f" ? "F" : "C";
}

/** A date/time to format. Anything unparseable formats as "-". */
export type Formattable = Date | string | number | null | undefined;

function toDate(value: Formattable): Date | null {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function pad(value: number): string {
    return String(value).padStart(2, "0");
}

/** The fields a date and a clock are written out of. */
interface WallClock {
    readonly year: number;
    /** 1-12, as a person counts them. */
    readonly month: number;
    readonly day: number;
    /** 0-23, whatever the clock format turns out to be. */
    readonly hours: number;
    readonly minutes: number;
    readonly seconds: number;
}

/**
 * One formatter per zone, kept.
 *
 * Building an `Intl.DateTimeFormat` is the expensive half of formatting a date,
 * and a table of two hundred rows formats two hundred of them. There are only
 * ever a handful of zones in play on one screen.
 */
const zoneFormats = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(timeZone: string): Intl.DateTimeFormat | null {
    const existing = zoneFormats.get(timeZone);
    if (existing) return existing;
    try {
        const format = new Intl.DateTimeFormat("en-US", {
            timeZone,
            // h23 rather than hour12: false, which still hands back "24" for
            // midnight in some engines.
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
        zoneFormats.set(timeZone, format);
        return format;
    } catch {
        // A zone this runtime does not know. The device's own clock is a better
        // answer than refusing to draw the time.
        return null;
    }
}

/**
 * What the clock says in one zone, or on this device when the zone is automatic.
 *
 * This is the one place a time is moved. Every screen formats through
 * `DisplayFormat`, so a preference set here reaches all of them, and nothing in
 * the dashboard has to reach for `toLocaleString` and get a server's idea of
 * midnight - which is what it would get, since half of these are drawn on the
 * server.
 */
export function wallClock(date: Date, timeZone: string): WallClock {
    const format = timeZone === AUTOMATIC_TIME_ZONE ? null : zoneFormat(timeZone);
    if (!format) {
        return {
            year: date.getFullYear(),
            month: date.getMonth() + 1,
            day: date.getDate(),
            hours: date.getHours(),
            minutes: date.getMinutes(),
            seconds: date.getSeconds()
        };
    }
    const parts = new Map(format.formatToParts(date).map((part) => [part.type, part.value]));
    const read = (type: Intl.DateTimeFormatPartTypes, fallback: number) => {
        const value = Number(parts.get(type));
        return Number.isFinite(value) ? value : fallback;
    };
    return {
        year: read("year", date.getFullYear()),
        month: read("month", date.getMonth() + 1),
        day: read("day", date.getDate()),
        // Midnight comes back as 24 in some engines even under h23.
        hours: read("hour", date.getHours()) % 24,
        minutes: read("minute", date.getMinutes()),
        seconds: read("second", date.getSeconds())
    };
}

/**
 * The moment a wall clock reading names, in one zone.
 *
 * The inverse of `wallClock`, and the half a picker needs: somebody choosing
 * "the 8th at 09:00" has named a reading on a clock, and which instant that is
 * depends entirely on whose clock. Without this a message scheduled for nine in
 * the morning by somebody working to another zone goes at nine in the server's.
 *
 * Worked out by correction rather than by table: guess the instant as if the
 * reading were UTC, ask what that instant actually reads as in the zone, and
 * shift by the difference. Twice, because the first shift can cross a daylight
 * saving change and land in a different offset than the one it was corrected
 * for - the second pass settles it, and there is no third case.
 */
export function zonedInstant(
    reading: {
        readonly year: number;
        readonly month: number;
        readonly day: number;
        readonly hours: number;
        readonly minutes: number;
    },
    timeZone: string
): Date {
    const { year, month, day, hours, minutes } = reading;
    // Automatic is this device's own clock, which is what a Date built from
    // parts already is.
    if (timeZone === AUTOMATIC_TIME_ZONE || !zoneFormat(timeZone)) {
        return new Date(year, month - 1, day, hours, minutes, 0, 0);
    }

    const wanted = Date.UTC(year, month - 1, day, hours, minutes);
    let guess = wanted;
    for (let pass = 0; pass < 2; pass += 1) {
        const wall = wallClock(new Date(guess), timeZone);
        const lands = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hours, wall.minutes);
        if (lands === wanted) break;
        guess += wanted - lands;
    }
    return new Date(guess);
}

/** The formatters every screen uses. Bound to one set of preferences. */
export interface DisplayFormat {
    readonly preferences: DisplayPreferences;
    /** The BCP 47 tag numbers and money are written with: the language as the
     *  region writes numbers ("es-ES-u-nu-latn" for an English reader in Spain).
     *  For the screens that build their own `Intl.NumberFormat`. */
    readonly numberLocale: string;
    /** The `getDay()` index the week starts on, for the views that draw one. */
    readonly weekStartsOn: number;
    /** "31/07/2026", "07/31/26", ... */
    date(value: Formattable): string;
    /** "14:05", "2:05 PM". Seconds are opt-in. */
    time(value: Formattable, options?: { seconds?: boolean }): string;
    /** The date and the time, in that order. */
    dateTime(value: Formattable, options?: { seconds?: boolean }): string;
    /** A Celsius reading in the chosen unit, e.g. "42 C" or "108 F". */
    temperature(celsius: number | null | undefined): string;
    /** An amount in the chosen currency. */
    currency(amount: number | null | undefined): string;
    /** A plain number, grouped and punctuated the way the reader's region
     *  writes it ("1,234.5" or "1234,5"). */
    number(value: number | null | undefined, options?: Intl.NumberFormatOptions): string;
}

export function createDisplayFormat(preferences: DisplayPreferences): DisplayFormat {
    const { dateOrder, yearFormat, clock, temperature, currency, language, timeZone, region } = preferences;
    // `auto` that reached here unresolved (no request to detect from) reads as
    // the language's own country, the same on the server and in the browser.
    const numberLocale = numberLocaleFor(localeFor(language), region);

    function date(value: Formattable): string {
        const parsed = toDate(value);
        if (!parsed) return "-";
        const wall = wallClock(parsed, timeZone);
        const day = pad(wall.day);
        const month = pad(wall.month);
        const year = yearFormat === "yy" ? pad(wall.year % 100) : String(wall.year);
        return dateOrder === "mdy" ? `${month}/${day}/${year}` : `${day}/${month}/${year}`;
    }

    function time(value: Formattable, options?: { seconds?: boolean }): string {
        const parsed = toDate(value);
        if (!parsed) return "-";
        const wall = wallClock(parsed, timeZone);
        const seconds = options?.seconds ? `:${pad(wall.seconds)}` : "";
        const minutes = pad(wall.minutes);
        if (clock === "12h") {
            const hours = wall.hours % 12 === 0 ? 12 : wall.hours % 12;
            return `${hours}:${minutes}${seconds} ${wall.hours < 12 ? "AM" : "PM"}`;
        }
        return `${pad(wall.hours)}:${minutes}${seconds}`;
    }

    return {
        preferences,
        numberLocale,
        weekStartsOn: weekStartIndex(preferences.weekStart),
        date,
        time,
        dateTime(value, options) {
            const parsed = toDate(value);
            return parsed ? `${date(parsed)} ${time(parsed, options)}` : "-";
        },
        temperature(celsius) {
            if (celsius === null || celsius === undefined || !Number.isFinite(celsius)) return "-";
            return `${Math.round(toDisplayTemperature(celsius, temperature))} ${temperatureSuffix(temperature)}`;
        },
        currency(amount) {
            if (amount === null || amount === undefined || !Number.isFinite(amount)) return "-";
            return new Intl.NumberFormat(numberLocale, { style: "currency", currency }).format(amount);
        },
        number(value, options) {
            if (value === null || value === undefined || !Number.isFinite(value)) return "-";
            return new Intl.NumberFormat(numberLocale, options).format(value);
        }
    };
}

/** Formatters for the built-in defaults, for code with no preferences at hand. */
export const DEFAULT_DISPLAY_FORMAT: DisplayFormat = createDisplayFormat(DISPLAY_DEFAULTS);

/**
 * What somebody may choose to appear as, and what a dot may say.
 *
 * Here rather than beside the service that resolves it, because the picker is a
 * client component: a menu that imported the resolver would drag Prisma into the
 * browser bundle, and the words are the half both sides need.
 *
 * `auto` is what almost everybody keeps and means "work it out from whether I am
 * at the screen". The other three are somebody deciding, and a decision outranks
 * an observation - a green dot over the top of "do not disturb" would make the
 * setting a lie.
 */
export const PRESENCE_CHOICES = ["auto", "busy", "away", "invisible"] as const;

export type PresenceChoice = (typeof PRESENCE_CHOICES)[number];

export const PRESENCE_LABELS: Record<PresenceChoice, string> = {
    auto: "Online",
    busy: "Do not disturb",
    away: "Away",
    invisible: "Invisible"
};

/** What is actually drawn. Invisible is not one of these: there is no color for
 *  it, and a state that renders differently is a state that gives itself away. */
export const PRESENCE_STATES = ["online", "idle", "busy", "offline"] as const;

export type Presence = (typeof PRESENCE_STATES)[number];

export const PRESENCE_WORDS: Record<Presence, string> = {
    online: "Online",
    idle: "Away",
    busy: "Do not disturb",
    offline: "Offline"
};

/**
 * How long a chosen status holds before it goes back to being worked out.
 *
 * The reason this exists is the status people forget they set. "Do not disturb"
 * put on for a meeting and still on two days later is worse than never having
 * set it: everybody around them stops expecting an answer, and they are not
 * told. So the same list every application that solved this settled on, and the
 * last entry is the old behavior rather than an absence - somebody who means
 * "until I say otherwise" should be able to say it.
 *
 * Minutes rather than a timestamp, because it is chosen relative to now and the
 * moment it lands on is the server's to work out.
 */
export const PRESENCE_DURATIONS = [
    { minutes: 15, label: "For 15 minutes" },
    { minutes: 60, label: "For 1 hour" },
    { minutes: 8 * 60, label: "For 8 hours" },
    { minutes: 24 * 60, label: "For 24 hours" },
    { minutes: 3 * 24 * 60, label: "For 3 days" },
    { minutes: null, label: "Until I change it" }
] as const;

export type PresenceDuration = (typeof PRESENCE_DURATIONS)[number]["minutes"];

/** Whether a number is one of the durations offered, which is what stops a
 *  request naming a window nobody was given. */
export function isPresenceDuration(minutes: unknown): minutes is number {
    return (
        typeof minutes === "number" &&
        PRESENCE_DURATIONS.some((duration) => duration.minutes === minutes)
    );
}

/**
 * The line an account chooses to show beside its name.
 *
 * A different question from the dot: the dot says whether to expect a reply, and
 * this says why - "back Monday", "in the workshop". One sentence, because it is
 * read in a list beside thirty other names and anything longer is a paragraph
 * nobody finishes.
 */
export const MAX_STATUS = 100;

export const statusField = z.string().trim().max(MAX_STATUS, `At most ${MAX_STATUS} characters`);

/**
 * How long a status holds before it clears itself.
 *
 * The reason the last entry is not the default: the status people forget. One
 * set for an afternoon and still there the following week is worse than none at
 * all, because everybody around them has stopped reading it and nobody is told.
 * So the same ladder every client that solved this arrived at, and "until I
 * clear it" is offered rather than assumed.
 *
 * Minutes rather than a moment, because it is chosen relative to now and the
 * moment it lands on is the server's to work out.
 */
export const STATUS_DURATIONS = [
    { minutes: 30, label: "In 30 minutes" },
    { minutes: 60, label: "In 1 hour" },
    { minutes: 4 * 60, label: "In 4 hours" },
    { minutes: 24 * 60, label: "In 24 hours" },
    { minutes: null, label: "Don't clear" }
] as const;

export type StatusDuration = (typeof STATUS_DURATIONS)[number]["minutes"];

/** Whether a number is one of the windows offered, which is what stops a request
 *  naming one nobody was given. */
export function isStatusDuration(minutes: unknown): minutes is number {
    return (
        typeof minutes === "number" && STATUS_DURATIONS.some((entry) => entry.minutes === minutes)
    );
}

/**
 * How far ahead a window may reach.
 *
 * The ladders are relative and short, and a moment picked off a calendar is
 * neither - so it needs a ceiling of its own, or a typo of a year in a date
 * field sets a status that outlives the job. A year is past the point where
 * anybody means it and well short of the point where it looks like a bug.
 */
export const MAX_WINDOW_MS = 365 * 24 * 60 * 60_000;

/**
 * When a window ends: a length off the ladder, an exact moment, or neither.
 *
 * Two ways of saying the same thing because they are two different intentions.
 * "For an hour" is what somebody stepping into a meeting means, and the ladder
 * is faster than a date field for it. "Until Monday at nine" is what somebody
 * going on holiday means, and no ladder of relative lengths says it without
 * arithmetic. Neither is "until I change it", which stays the answer for
 * anybody who does not want to decide now.
 */
export interface WindowChoice {
    /** One of the offered lengths, or null for "until I change it". */
    readonly minutes?: number | null;
    /** An exact moment, as an ISO string. Wins over `minutes` when both arrive,
     *  which is only ever a client sending the field it did not clear. */
    readonly until?: string | null;
}

/** Whether an exact moment is one this would store: a real reading, still ahead,
 *  and inside the ceiling. */
export function isWindowMoment(value: unknown, now: Date = new Date()): value is string {
    if (typeof value !== "string" || !value.trim()) return false;
    const at = new Date(value).getTime();
    if (!Number.isFinite(at)) return false;
    return at > now.getTime() && at - now.getTime() <= MAX_WINDOW_MS;
}

/** The moment a window choice lands on, or null for one that never ends. Pure,
 *  and the one place the two ways of saying it are turned into the one thing
 *  that gets stored. */
export function windowEndsAt(choice: WindowChoice, now: Date = new Date()): Date | null {
    if (choice.until) return new Date(choice.until);
    if (choice.minutes === null || choice.minutes === undefined) return null;
    return new Date(now.getTime() + choice.minutes * 60_000);
}

/** The pair of fields, checked against one of the ladders. Shared, because the
 *  status and the presence pickers offer different lengths and the same dates. */
function windowChoiceSchema(offered: readonly { readonly minutes: number | null }[]) {
    return z.object({
        minutes: z
            .number()
            .nullable()
            .optional()
            .refine(
                (value) =>
                    value === null ||
                    value === undefined ||
                    offered.some((entry) => entry.minutes === value),
                "Not one of the windows offered"
            ),
        until: z
            .string()
            .trim()
            .nullable()
            .optional()
            .refine(
                (value) => !value || isWindowMoment(value),
                "Pick a moment in the future, no more than a year ahead"
            )
    });
}

export const presenceWindowSchema = windowChoiceSchema(PRESENCE_DURATIONS);

export const statusWindowSchema = windowChoiceSchema(STATUS_DURATIONS);

/** Setting the line, and when it clears. No window at all is "until I clear it";
 *  an empty line clears it now, which is how it is taken off. */
export const userStatusSchema = statusWindowSchema.extend({ text: statusField });

export type UserStatusInput = z.infer<typeof userStatusSchema>;

/**
 * Whether a status is still standing, right now.
 *
 * Pure, and the whole rule, because three places ask it: the screen that draws
 * somebody's line, the picker that shows the owner their own, and the write that
 * decides whether to bother storing one. A lapsed status is not a status, and
 * nothing sweeps them - which only works if everybody agrees on this function.
 */
export function statusInForce(
    status: { readonly statusText: string; readonly statusUntil: Date | string | null },
    now: Date = new Date()
): boolean {
    if (!status.statusText.trim()) return false;
    if (!status.statusUntil) return true;
    return new Date(status.statusUntil).getTime() > now.getTime();
}

/**
 * What an account says about itself.
 *
 * Longer than a status and shorter than a page: it is read on a profile panel
 * beside a conversation, where the conversation is the point and this is the
 * context.
 */
export const MAX_DESCRIPTION = 280;

export const descriptionField = z
    .string()
    .trim()
    .max(MAX_DESCRIPTION, `At most ${MAX_DESCRIPTION} characters`);

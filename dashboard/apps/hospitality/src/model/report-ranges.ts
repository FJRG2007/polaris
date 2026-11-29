/**
 * The days a sales report covers, on the venue's own clock: "today" in Sevilla
 * starts at midnight in Sevilla, whatever zone the server runs in, and a day
 * that changes the clocks is 23 or 25 hours long. A range is whole local days,
 * `from` to `to` inclusive, turned into the instants `[start, end)` the
 * database compares closing times against.
 *
 * The comparison is the period just before, of the same length; a single day
 * is compared with the same weekday a week earlier (a Friday with a Friday).
 * While the range is still running (today), the earlier period is cut at the
 * same point, so the morning is never compared with a whole day.
 *
 * Pure.
 */

import { z } from "zod";

export const REPORT_PRESETS = ["today", "yesterday", "last7", "last30", "thisMonth", "lastMonth", "custom"] as const;
export type ReportPreset = (typeof REPORT_PRESETS)[number];

/** The longest range one report reads: a year and a day (a leap year). */
export const MAX_RANGE_DAYS = 366;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_DAY = 86_400_000;

/** A calendar date that exists ("2026-02-30" does not). */
export function validDay(value: string): boolean {
    const parts = DAY.exec(value);
    if (!parts) return false;
    const at = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
    return at.toISOString().slice(0, 10) === value;
}

export function validZone(zone: string): boolean {
    if (!zone || zone.length > 64) return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

const day = z.string().refine(validDay);

export const reportInput = z
    .object({
        venueId: z.string().uuid().nullable().default(null),
        preset: z.enum(REPORT_PRESETS).default("today"),
        from: day.optional(),
        to: day.optional(),
        /** The reader's own zone: used only for a venue that has no zone and no country. */
        zone: z.string().trim().max(64).optional()
    })
    .refine((x) => x.preset !== "custom" || (x.from !== undefined && x.to !== undefined), { path: ["from"] })
    .refine((x) => !x.from || !x.to || (x.from <= x.to && daysBetween(x.from, x.to) < MAX_RANGE_DAYS), { path: ["to"] });
export type ReportInput = z.infer<typeof reportInput>;

/** The main zone of a country, for a venue that never chose one. */
const COUNTRY_ZONE: Readonly<Record<string, string>> = {
    ES: "Europe/Madrid", "ES-CN": "Atlantic/Canary", "ES-CE": "Africa/Ceuta", "ES-ML": "Africa/Ceuta",
    PT: "Europe/Lisbon", "PT-20": "Atlantic/Azores", "PT-30": "Atlantic/Madeira", FR: "Europe/Paris",
    IT: "Europe/Rome", DE: "Europe/Berlin", AT: "Europe/Vienna", NL: "Europe/Amsterdam", BE: "Europe/Brussels",
    IE: "Europe/Dublin", GB: "Europe/London", CH: "Europe/Zurich", US: "America/New_York",
    MX: "America/Mexico_City", AR: "America/Argentina/Buenos_Aires", CO: "America/Bogota", CL: "America/Santiago"
};

/** The zone a venue's days are counted in: its own, else its country's, else the reader's, else UTC. */
export function reportZone(venue: { readonly timeZone?: string | null; readonly country?: string | null }, reader?: string | null): string {
    const own = venue.timeZone?.trim();
    if (own && validZone(own)) return own;
    const country = COUNTRY_ZONE[(venue.country ?? "").trim().toUpperCase()];
    if (country) return country;
    const theirs = reader?.trim();
    return theirs && validZone(theirs) ? theirs : "UTC";
}

/** Milliseconds the zone is ahead of UTC at `at`. */
function offsetAt(at: number, zone: string): number {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        })
            .formatToParts(new Date(at))
            .map((p) => [p.type, p.value])
    );
    const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
    return wall - Math.floor(at / 1000) * 1000;
}

/** The local calendar date of an instant in a zone. */
export function localDay(at: Date | number, zone: string): string {
    const time = typeof at === "number" ? at : at.getTime();
    return new Date(time + offsetAt(time, zone)).toISOString().slice(0, 10);
}

export function addDays(value: string, days: number): string {
    const parts = DAY.exec(value);
    if (!parts) throw new RangeError(`not a day: ${value}`);
    return new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]) + days)).toISOString().slice(0, 10);
}

/** Days from `a` to `b` (0 for the same day). */
export function daysBetween(a: string, b: string): number {
    return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / MS_DAY);
}

/**
 * The instant a local day starts in a zone. Where the clocks skip midnight
 * itself, the first instant that exists that day.
 */
export function dayStart(value: string, zone: string): Date {
    const wall = Date.parse(`${value}T00:00:00Z`);
    let at = wall - offsetAt(wall, zone);
    at = wall - offsetAt(at, zone);
    // A skipped midnight lands on the day before: step forward to the day itself.
    while (localDay(at, zone) < value) at += 3_600_000;
    return new Date(at);
}

export interface ReportPeriod {
    /** First local day, inclusive. */
    readonly from: string;
    /** Last local day, inclusive. */
    readonly to: string;
    readonly start: Date;
    /** Exclusive. */
    readonly end: Date;
}

export interface ReportRange extends ReportPeriod {
    readonly preset: ReportPreset;
    readonly zone: string;
    readonly days: number;
    /** Still running: it ends after now, so the figures are so far. */
    readonly partial: boolean;
    /** What it is compared with. */
    readonly previous: ReportPeriod;
    /** "week": the same weekday a week earlier; "period": the days just before. */
    readonly compare: "week" | "period";
}

function period(from: string, to: string, zone: string): ReportPeriod {
    return { from, to, start: dayStart(from, zone), end: dayStart(addDays(to, 1), zone) };
}

/** The days a preset (or a custom pick) covers, as of `now`, in `zone`. */
export function resolveRange(input: { preset: ReportPreset; from?: string; to?: string }, zone: string, now: Date = new Date()): ReportRange {
    const today = localDay(now, zone);
    const month = today.slice(0, 8);
    const [from, to] = ((): [string, string] => {
        switch (input.preset) {
            case "yesterday":
                return [addDays(today, -1), addDays(today, -1)];
            case "last7":
                return [addDays(today, -6), today];
            case "last30":
                return [addDays(today, -29), today];
            case "thisMonth":
                return [`${month}01`, today];
            case "lastMonth": {
                const first = addDays(`${month}01`, -1).slice(0, 8);
                return [`${first}01`, addDays(`${month}01`, -1)];
            }
            case "custom": {
                const a = input.from ?? today;
                const b = input.to ?? a;
                const [lo, hi] = a <= b ? [a, b] : [b, a];
                return [lo, daysBetween(lo, hi) >= MAX_RANGE_DAYS ? addDays(lo, MAX_RANGE_DAYS - 1) : hi];
            }
            default:
                return [today, today];
        }
    })();
    const own = period(from, to, zone);
    const days = daysBetween(from, to) + 1;
    const shift = days === 1 ? 7 : days;
    const before = period(addDays(from, -shift), addDays(to, -shift), zone);
    const partial = own.end.getTime() > now.getTime();
    // While it runs, the earlier period stops at the same point of its own.
    const elapsed = Math.max(0, now.getTime() - own.start.getTime());
    const previous = partial ? { ...before, end: new Date(Math.min(before.end.getTime(), before.start.getTime() + elapsed)) } : before;
    return { ...own, preset: input.preset, zone, days, partial, previous, compare: days === 1 ? "week" : "period" };
}

/** Every local day of a range, in order (at most MAX_RANGE_DAYS). */
export function daysOf(range: Pick<ReportPeriod, "from" | "to">): string[] {
    const count = Math.min(daysBetween(range.from, range.to) + 1, MAX_RANGE_DAYS);
    return Array.from({ length: Math.max(0, count) }, (_, i) => addDays(range.from, i));
}

/**
 * The days a sales report covers, on the venue's own clock: "today" in Sevilla
 * starts in Sevilla, whatever zone the server runs in, and a day that changes
 * the clocks is 23 or 25 hours long. A day is a business day: it ends when the
 * venue says (06:00 unless it changed it), so the bar's 02:00 round counts for
 * the night it was served, not the morning after. A range is whole local days,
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

/** When a venue's business day ends, in minutes after midnight, unless it says otherwise. */
export const DAY_ENDS_AT = 360;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_DAY = 86_400_000;

/** A calendar date that exists ("2026-02-30" does not). */
export function validDay(value: string): boolean {
    const parts = DAY.exec(value);
    if (!parts) return false;
    const at = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
    return at.toISOString().slice(0, 10) === value;
}

const day = z.string().refine(validDay);

export const reportInput = z
    .object({
        venueId: z.string().uuid().nullable().default(null),
        /** Every venue the manager runs, added up per currency (the venue is then ignored). */
        all: z.boolean().default(false),
        preset: z.enum(REPORT_PRESETS).default("today"),
        from: day.optional(),
        to: day.optional(),
        /** The reader's own zone: used only for a venue that has no zone and no country. */
        zone: z.string().trim().max(64).optional()
    })
    .refine((x) => x.preset !== "custom" || (x.from !== undefined && x.to !== undefined), { path: ["from"] })
    .refine((x) => !x.from || !x.to || (x.from <= x.to && daysBetween(x.from, x.to) < MAX_RANGE_DAYS), { path: ["to"] });
export type ReportInput = z.infer<typeof reportInput>;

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

/** A day's end as whole minutes 0..1439; anything else is midnight. */
function endsOf(endsAt: number | null | undefined): number {
    const minutes = Math.floor(Number(endsAt ?? 0));
    return Number.isFinite(minutes) && minutes > 0 && minutes < 1440 ? minutes : 0;
}

/** The wall clock of an instant in a zone, as milliseconds of a UTC date. */
function wallOf(at: number, zone: string): number {
    return at + offsetAt(at, zone);
}

/** The local calendar date of an instant in a zone. */
export function localDay(at: Date | number, zone: string): string {
    return businessDay(at, zone, 0);
}

/**
 * The business day an instant belongs to: its local date, or the day before
 * while the wall clock is still before `endsAt` (minutes after midnight). Read
 * off the wall clock, as the database groups it, so a day that changes the
 * clocks still ends at 06:00 on the clock on the wall.
 */
export function businessDay(at: Date | number, zone: string, endsAt: number = 0): string {
    const time = typeof at === "number" ? at : at.getTime();
    return new Date(wallOf(time, zone) - endsOf(endsAt) * 60_000).toISOString().slice(0, 10);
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
 * The instant a business day starts in a zone: the first time the wall clock
 * reads `endsAt` (minutes after midnight) on that date. Where the clocks skip
 * that time, the first instant after it that exists; where they repeat it,
 * the first of the two.
 */
export function dayStart(value: string, zone: string, endsAt: number = 0): Date {
    const target = Date.parse(`${value}T00:00:00Z`) + endsOf(endsAt) * 60_000;
    let at = target - offsetAt(target, zone);
    at = target - offsetAt(at, zone);
    if (wallOf(at, zone) === target) {
        // An hour the clocks repeat: the earlier pass is the start.
        const earlier = at - 3_600_000;
        return new Date(wallOf(earlier, zone) === target ? earlier : at);
    }
    // A skipped time: the first instant whose wall clock is at or past it.
    let lo = at - 3 * 3_600_000;
    let hi = at + 3 * 3_600_000;
    while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (wallOf(mid, zone) >= target) hi = mid;
        else lo = mid;
    }
    return new Date(hi);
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
    /** When each of its days ends, in minutes after midnight. */
    readonly dayEndsAt: number;
    readonly days: number;
    /** Still running: it ends after now, so the figures are so far. */
    readonly partial: boolean;
    /** What it is compared with. */
    readonly previous: ReportPeriod;
    /** "week": the same weekday a week earlier; "period": the days just before. */
    readonly compare: "week" | "period";
}

function period(from: string, to: string, zone: string, endsAt: number): ReportPeriod {
    return { from, to, start: dayStart(from, zone, endsAt), end: dayStart(addDays(to, 1), zone, endsAt) };
}

/**
 * The days a preset (or a custom pick) covers, as of `now`, in `zone`, each
 * ending at `endsAt` minutes after midnight (0: at midnight).
 */
export function resolveRange(input: { preset: ReportPreset; from?: string; to?: string }, zone: string, now: Date = new Date(), endsAt: number = 0): ReportRange {
    const dayEndsAt = endsOf(endsAt);
    const today = businessDay(now, zone, dayEndsAt);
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
    const own = period(from, to, zone, dayEndsAt);
    const days = daysBetween(from, to) + 1;
    const shift = days === 1 ? 7 : days;
    const before = period(addDays(from, -shift), addDays(to, -shift), zone, dayEndsAt);
    const partial = own.end.getTime() > now.getTime();
    // While it runs, the earlier period stops at the same point of its own.
    const elapsed = Math.max(0, now.getTime() - own.start.getTime());
    const previous = partial ? { ...before, end: new Date(Math.min(before.end.getTime(), before.start.getTime() + elapsed)) } : before;
    return { ...own, preset: input.preset, zone, dayEndsAt, days, partial, previous, compare: days === 1 ? "week" : "period" };
}

/** Every local day of a range, in order (at most MAX_RANGE_DAYS). */
export function daysOf(range: Pick<ReportPeriod, "from" | "to">): string[] {
    const count = Math.min(daysBetween(range.from, range.to) + 1, MAX_RANGE_DAYS);
    return Array.from({ length: Math.max(0, count) }, (_, i) => addDays(range.from, i));
}

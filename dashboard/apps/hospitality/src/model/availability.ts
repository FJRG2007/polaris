/**
 * When something is on: a product's selling hours and channels, a happy
 * hour's days and times, a promotion's dates. Everything is read on the
 * venue's own clock (its zone, or the main zone of its country), so a server
 * running on UTC still opens happy hour at 18:00 in Sevilla.
 *
 * Pure: the order screen grays out what the server would refuse, from the
 * same function.
 */

import { z } from "zod";

/**
 * Where an order is eaten: at a table, taken away from the counter, or taken
 * to the customer. A product whose hours were saved before delivery existed
 * and named takeaway was given delivery too (migration
 * `20290125000800_hospitality_delivery`), so nothing changed what it shows.
 */
export const CHANNELS = ["dineIn", "takeaway", "delivery"] as const;
export type Channel = (typeof CHANNELS)[number];

/** The channel of a stored order: a delivery says so; otherwise a table's check is dine-in and any other takeaway. */
export function channelOf(order: { readonly tableId: string | null; readonly channel?: string | null }): Channel {
    if (order.channel === "delivery") return "delivery";
    return order.tableId ? "dineIn" : "takeaway";
}

const minute = z.number().int().min(0).max(1439);
const weekDays = z.array(z.number().int().min(0).max(6)).max(7);

/** One stretch of selling hours: on these days, from..to. Lunch 13:00-16:00 Mon-Fri is one. */
export const hoursWindowSchema = z.object({
    /** 0 Sunday .. 6 Saturday; empty is every day. */
    days: weekDays.default([]),
    /** Minutes after midnight; both null is all day. `from > to` runs past midnight. */
    from: minute.nullable().default(null),
    to: minute.nullable().default(null)
});
export type HoursWindow = z.infer<typeof hoursWindowSchema>;

/** The most stretches one schedule holds: a lunch, a dinner and a weekend brunch fit with room to spare. */
export const MAX_WINDOWS = 6;

/**
 * When something is sold. `windows` is the list of stretches (lunch and dinner
 * are two), any of which puts it on sale. A schedule saved before there could
 * be several has no `windows` and is read from its one `days`/`from`/`to`, so
 * nothing stored changes meaning; a new save writes its first stretch there
 * too, for a screen that has not been updated yet.
 */
export const scheduleSchema = z.object({
    /** 0 Sunday .. 6 Saturday; empty is every day. */
    days: weekDays.default([]),
    /** Minutes after midnight; both null is all day. `from > to` runs past midnight. */
    from: minute.nullable().default(null),
    to: minute.nullable().default(null),
    /** Empty is every channel. */
    channels: z.array(z.enum(CHANNELS)).max(3).default([]),
    /** The stretches it is sold in; empty reads the one above. */
    windows: z.array(hoursWindowSchema).max(MAX_WINDOWS).default([])
});
/** `windows` may be missing on a schedule built before there could be several; `windowsOf` reads both. */
export type Schedule = Omit<z.infer<typeof scheduleSchema>, "windows"> & { windows?: HoursWindow[] };

/** The stretches a schedule sells in: its own list, else the one stretch an older save kept. */
export function windowsOf(schedule: Pick<Schedule, "days" | "from" | "to"> & { readonly windows?: readonly HoursWindow[] }): HoursWindow[] {
    if (schedule.windows && schedule.windows.length > 0) return schedule.windows.map((w) => ({ days: [...w.days], from: w.from, to: w.to }));
    return [{ days: [...schedule.days], from: schedule.from, to: schedule.to }];
}

/** A schedule as it is saved: its stretches, and the first one again where an older screen reads it. */
export function scheduleFrom(windows: readonly HoursWindow[], channels: readonly Channel[]): Schedule {
    const list = windows.length > 0 ? windows.slice(0, MAX_WINDOWS) : [{ days: [], from: null, to: null }];
    const first = list[0]!;
    return { days: [...first.days], from: first.from, to: first.to, channels: [...channels], windows: list.map((w) => ({ days: [...w.days], from: w.from, to: w.to })) };
}

/** A stored schedule, or null (always) when there is none or it cannot be read. */
export function readSchedule(raw: unknown): Schedule | null {
    if (raw === null || raw === undefined) return null;
    const parsed = scheduleSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

export interface Clock {
    /** 0 Sunday .. 6 Saturday. */
    readonly day: number;
    readonly minute: number;
    /** YYYY-MM-DD. */
    readonly date: string;
}

/** The main zone of a country, for a venue that never set one. The one table: happy hours and reports both read it. */
const COUNTRY_ZONE: Readonly<Record<string, string>> = {
    ES: "Europe/Madrid", "ES-CN": "Atlantic/Canary", "ES-CE": "Africa/Ceuta", "ES-ML": "Africa/Ceuta",
    PT: "Europe/Lisbon", "PT-20": "Atlantic/Azores", "PT-30": "Atlantic/Madeira", FR: "Europe/Paris",
    IT: "Europe/Rome", DE: "Europe/Berlin", AT: "Europe/Vienna", NL: "Europe/Amsterdam", BE: "Europe/Brussels",
    IE: "Europe/Dublin", GB: "Europe/London", CH: "Europe/Zurich", US: "America/New_York",
    MX: "America/Mexico_City", AR: "America/Argentina/Buenos_Aires", CO: "America/Bogota", CL: "America/Santiago"
};

/**
 * The zone a venue's clock runs on: its own, else its country's, else
 * `fallback` (the reader's, where there is one), else UTC.
 */
export function venueZone(venue: { readonly timeZone?: string | null; readonly country?: string | null }, fallback?: string | null): string {
    const own = venue.timeZone?.trim();
    if (own && validZone(own)) return own;
    const country = COUNTRY_ZONE[(venue.country ?? "").trim().toUpperCase()];
    if (country) return country;
    const theirs = fallback?.trim();
    return theirs && validZone(theirs) ? theirs : "UTC";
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

const WEEKDAY: Readonly<Record<string, number>> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall clock at `at` in `zone`. */
export function clockAt(at: Date | number, zone: string): Clock {
    const format = new Intl.DateTimeFormat("en-US", {
        timeZone: validZone(zone) ? zone : "UTC",
        weekday: "short",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    });
    const parts = Object.fromEntries(format.formatToParts(new Date(at)).map((p) => [p.type, p.value]));
    const hour = Number(parts.hour) % 24;
    return { day: WEEKDAY[parts.weekday ?? "Sun"] ?? 0, minute: hour * 60 + Number(parts.minute), date: `${parts.year}-${parts.month}-${parts.day}` };
}

/**
 * The day a stretch running at `clock` started on: in the small hours of a
 * window past midnight that is yesterday, so "Friday 22:00 to 02:00" is Friday
 * night, and so is its last date.
 */
export function startedOn(from: number | null, to: number | null, clock: Clock): Clock {
    if (from === null || to === null || from <= to || clock.minute >= to) return clock;
    const date = clock.date ? new Date(Date.parse(`${clock.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : "";
    return { day: (clock.day + 6) % 7, minute: clock.minute, date };
}

/** Whether `clock` falls in the days and the from..to window (a window past midnight wraps). */
export function inWindow(days: readonly number[], from: number | null, to: number | null, clock: Clock): boolean {
    if (days.length > 0 && !days.includes(startedOn(from, to, clock).day)) return false;
    if (from === null || to === null || from === to) return true;
    return from < to ? clock.minute >= from && clock.minute < to : clock.minute >= from || clock.minute < to;
}

/** Whether `clock.date` is inside the inclusive date range; an open end is no limit. */
export function inDates(startsOn: string | null | undefined, endsOn: string | null | undefined, clock: Clock): boolean {
    if (startsOn && clock.date < startsOn) return false;
    if (endsOn && clock.date > endsOn) return false;
    return true;
}

/** Whether a product with `schedule` is sold at `clock` on `channel`: on one of its channels, in any of its stretches. */
export function soldNow(schedule: Schedule | null, clock: Clock, channel: Channel): boolean {
    if (!schedule) return true;
    if (schedule.channels.length > 0 && !schedule.channels.includes(channel)) return false;
    return windowsOf(schedule).some((w) => inWindow(w.days, w.from, w.to, clock));
}

/**
 * Whether a product is sold now: its own schedule, its category's and - where
 * the check is in an area that gave it hours of its own ("no paella on the
 * terrace after 16:00") - the area's all allow it. Any of them missing is
 * always, so a product with no area hours sells exactly as it did before.
 */
export function onSaleNow(
    own: Schedule | null | undefined,
    category: Schedule | null | undefined,
    clock: Clock,
    channel: Channel,
    area?: Schedule | null
): boolean {
    return soldNow(own ?? null, clock, channel) && soldNow(category ?? null, clock, channel) && soldNow(area ?? null, clock, channel);
}

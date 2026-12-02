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

export const scheduleSchema = z.object({
    /** 0 Sunday .. 6 Saturday; empty is every day. */
    days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    /** Minutes after midnight; both null is all day. `from > to` runs past midnight. */
    from: minute.nullable().default(null),
    to: minute.nullable().default(null),
    /** Empty is every channel. */
    channels: z.array(z.enum(CHANNELS)).max(3).default([])
});
export type Schedule = z.infer<typeof scheduleSchema>;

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

/** Whether `clock` falls in the days and the from..to window (a window past midnight wraps). */
export function inWindow(days: readonly number[], from: number | null, to: number | null, clock: Clock): boolean {
    if (days.length > 0 && !days.includes(clock.day)) return false;
    if (from === null || to === null || from === to) return true;
    return from < to ? clock.minute >= from && clock.minute < to : clock.minute >= from || clock.minute < to;
}

/** Whether `clock.date` is inside the inclusive date range; an open end is no limit. */
export function inDates(startsOn: string | null | undefined, endsOn: string | null | undefined, clock: Clock): boolean {
    if (startsOn && clock.date < startsOn) return false;
    if (endsOn && clock.date > endsOn) return false;
    return true;
}

/** Whether a product with `schedule` is sold at `clock` on `channel`. */
export function soldNow(schedule: Schedule | null, clock: Clock, channel: Channel): boolean {
    if (!schedule) return true;
    if (schedule.channels.length > 0 && !schedule.channels.includes(channel)) return false;
    return inWindow(schedule.days, schedule.from, schedule.to, clock);
}

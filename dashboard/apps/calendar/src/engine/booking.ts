/**
 * Booking pages: the slots a visitor may pick.
 *
 * Availability is weekly hours plus per-date overrides in the page's own time
 * zone (an override of `[]` closes that day). A slot must start after the
 * minimum notice and within the horizon, both counted from now; with its
 * buffers around it, it must not touch a busy time, and it keeps the larger
 * buffer clear on both sides of another booking, whose own buffers count; and a
 * day that already has `maxPerDay` bookings offers nothing. Slots start every
 * `slotMinutes` from the start of each availability window, computed on the
 * zone's wall clock so a clock change moves no slot off its hour.
 *
 * On top of that a page may open only between two dates, close date ranges
 * (holidays), cap the meetings of a week or a month, and seat several people in
 * one slot: a slot with seats left stays offered to the next person and is not
 * a new meeting for any cap, and the people already in it do not block it.
 */

import type { BusyInterval } from "./types";
import type { HoursRange, WorkingHours } from "./freebusy";
import { addDays } from "./zones";
import { instantAt, localDate, localDays, minutesOf, weekdayIndex } from "./hours";

/** When a booking page takes bookings. */
export interface Availability {
    readonly weekly: WorkingHours;
    /** Per local date, replacing that weekday's hours; `[]` = closed. */
    readonly overrides: Readonly<Record<string, readonly HoursRange[]>>;
}

/** Everything `bookingSlots` needs. Minutes throughout. */
export interface BookingInput {
    readonly durationMinutes: number;
    readonly slotMinutes: number;
    readonly bufferBefore: number;
    readonly bufferAfter: number;
    readonly noticeMinutes: number;
    readonly maxPerDay: number | null;
    readonly horizonDays: number;
    readonly timezone: string;
    readonly availability: Availability;
    readonly busy: readonly BusyInterval[];
    readonly bookings: readonly { readonly start: Date; readonly end: Date }[];
    readonly now: Date;
    readonly from: Date;
    readonly to: Date;
    /** First and last local date the page takes bookings on, inclusive. */
    readonly firstDate?: string | null;
    readonly lastDate?: string | null;
    /** Local date ranges, inclusive, that offer nothing. */
    readonly excluded?: readonly { readonly from: string; readonly to: string }[];
    /** Meetings a week (Monday to Sunday) and a calendar month may hold. */
    readonly maxPerWeek?: number | null;
    readonly maxPerMonth?: number | null;
    /** People one slot takes. 1 = a slot is gone once booked. */
    readonly seats?: number;
    /** The bookings the daily, weekly and monthly caps count, when they are not
     *  `bookings`: one round-robin host's slots are blocked by that host's own
     *  bookings, while the page's caps count every host's. */
    readonly counted?: readonly { readonly start: Date; readonly end: Date }[];
}

/** One slot offered, and on a page with seats how many are still free in it. */
export interface OfferedSlot {
    readonly start: Date;
    readonly end: Date;
    readonly seatsLeft?: number;
}

/** The Monday of the week a local date falls in: the key weekly caps count by. */
export function weekOf(date: string): string {
    return addDays(date, -((weekdayIndex(date) + 6) % 7));
}

const MINUTE = 60_000;

/** The slots a booking page offers between `from` and `to`, in order. */
export function bookingSlots(input: BookingInput): OfferedSlot[] {
    const earliest = Math.max(
        input.from.getTime(),
        input.now.getTime() + input.noticeMinutes * MINUTE
    );
    const latest = Math.min(
        input.to.getTime(),
        input.now.getTime() + input.horizonDays * 86_400_000
    );
    if (latest <= earliest || input.durationMinutes <= 0) return [];
    const step = Math.max(1, Math.floor(input.slotMinutes || input.durationMinutes));
    const seats = Math.max(1, Math.floor(input.seats ?? 1));
    // One meeting per distinct start: the people seated in it are one booking
    // for every cap.
    const taken = new Map<number, number>();
    for (const booking of input.bookings)
        taken.set(booking.start.getTime(), (taken.get(booking.start.getTime()) ?? 0) + 1);
    const starts = new Set<number>(
        (input.counted ?? input.bookings).map((booking) => booking.start.getTime())
    );
    const perDay = new Map<string, number>();
    const perWeek = new Map<string, number>();
    const perMonth = new Map<string, number>();
    const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
    for (const start of starts) {
        const day = localDate(new Date(start), input.timezone);
        bump(perDay, day);
        bump(perWeek, weekOf(day));
        bump(perMonth, day.slice(0, 7));
    }
    const full = (date: string) =>
        (input.maxPerDay != null && (perDay.get(date) ?? 0) >= input.maxPerDay) ||
        (input.maxPerWeek != null && (perWeek.get(weekOf(date)) ?? 0) >= input.maxPerWeek) ||
        (input.maxPerMonth != null && (perMonth.get(date.slice(0, 7)) ?? 0) >= input.maxPerMonth);
    const closed = (date: string) =>
        (input.firstDate != null && date < input.firstDate) ||
        (input.lastDate != null && date > input.lastDate) ||
        (input.excluded ?? []).some((range) => date >= range.from && date <= range.to);
    const spacing = Math.max(input.bufferBefore, input.bufferAfter) * MINUTE;
    const found: OfferedSlot[] = [];
    for (const date of localDays(new Date(earliest), new Date(latest), input.timezone)) {
        if (closed(date)) continue;
        const dayFull = full(date);
        const key = String(weekdayIndex(date)) as keyof WorkingHours;
        const windows = input.availability.overrides[date] ?? input.availability.weekly[key] ?? [];
        for (const window of windows) {
            const open = minutesOf(window.from);
            const close = minutesOf(window.to);
            for (let minute = open; minute + input.durationMinutes <= close; minute += step) {
                const start = instantAt(date, minute, input.timezone).getTime();
                const end = start + input.durationMinutes * MINUTE;
                if (start < earliest || start >= latest || end <= start) continue;
                const seated = seats > 1 ? (taken.get(start) ?? 0) : 0;
                if (seated >= seats) continue;
                // Joining a meeting that already has people adds none to a cap.
                if (seated === 0 && dayFull) continue;
                const guardFrom = start - input.bufferBefore * MINUTE;
                const guardTo = end + input.bufferAfter * MINUTE;
                if (
                    input.busy.some(
                        (interval) =>
                            interval.start.getTime() < guardTo && interval.end.getTime() > guardFrom
                    )
                )
                    continue;
                if (
                    input.bookings.some(
                        (booking) =>
                            !(seated > 0 && booking.start.getTime() === start) &&
                            booking.start.getTime() - spacing < end &&
                            booking.end.getTime() + spacing > start
                    )
                )
                    continue;
                if (found.some((slot) => slot.start.getTime() === start)) continue;
                found.push(
                    seats > 1
                        ? { start: new Date(start), end: new Date(end), seatsLeft: seats - seated }
                        : { start: new Date(start), end: new Date(end) }
                );
            }
        }
    }
    return found.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** One host of a round-robin page: their own busy time and bookings. */
export interface TeamMember {
    readonly id: string;
    readonly busy: readonly BusyInterval[];
    readonly bookings: readonly { readonly start: Date; readonly end: Date }[];
}

/**
 * The slots a round-robin page offers: a time any one host is free for, each
 * host checked against their own busy time and their own bookings, while the
 * page's caps count every host's bookings together. Each slot names the hosts
 * free for it, in the order given.
 */
export function roundRobinSlots(
    input: Omit<BookingInput, "busy" | "bookings" | "counted">,
    members: readonly TeamMember[]
): (OfferedSlot & { readonly hosts: readonly string[] })[] {
    const every = members.flatMap((member) => member.bookings);
    const byStart = new Map<number, { slot: OfferedSlot; hosts: string[] }>();
    for (const member of members) {
        for (const slot of bookingSlots({
            ...input,
            busy: member.busy,
            bookings: member.bookings,
            counted: every
        })) {
            const key = slot.start.getTime();
            const found = byStart.get(key);
            if (found) found.hosts.push(member.id);
            else byStart.set(key, { slot, hosts: [member.id] });
        }
    }
    return [...byStart.values()]
        .sort((a, b) => a.slot.start.getTime() - b.slot.start.getTime())
        .map(({ slot, hosts }) => ({ ...slot, hosts }));
}

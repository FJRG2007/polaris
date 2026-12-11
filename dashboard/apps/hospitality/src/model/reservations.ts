/**
 * Bookings and the waitlist: what the host stand takes, and the rules the
 * floor and the list read from it. A booking has a time and maybe a table; a
 * party on the waitlist has the wait they were quoted. Pure, so every rule
 * here is asserted in a test.
 */

import { z } from "zod";

const id = z.string().uuid();

export const RESERVATION_KINDS = ["booking", "waitlist"] as const;
export type ReservationKind = (typeof RESERVATION_KINDS)[number];

/** booked/waiting: still to come. seated: sat down. canceled / noshow: will not. */
export const RESERVATION_STATUSES = ["booked", "waiting", "seated", "cancelled", "noshow"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** The quoted waits the stand offers in one tap, in minutes. */
export const QUOTE_CHOICES = [10, 15, 20, 30, 45, 60] as const;

/** A booking shows on its table from this long before its time... */
export const HOLD_BEFORE_MS = 90 * 60_000;
/** ...until this long after it, when a party that has not come is late. */
export const HOLD_AFTER_MS = 30 * 60_000;

/** One shared normalizer for the stand's form, on the screen and on the server. */
export function normalizeGuest<T extends { name: string; phone?: string; note?: string }>(
    input: T
): T {
    // Each word starts with a capital; the rest stays as typed, so "McDonald" keeps its D.
    const name = input.name
        .trim()
        .replace(/\s+/g, " ")
        .replace(
            /(^|\s)(\p{Ll})/gu,
            (_, gap: string, letter: string) => gap + letter.toUpperCase()
        );
    return {
        ...input,
        name,
        ...(input.phone === undefined ? {} : { phone: input.phone.trim().replace(/[^\d+]/g, "") }),
        ...(input.note === undefined ? {} : { note: input.note.trim() })
    };
}

/** A phone as stored: digits, an optional + first, or nothing at all. */
export const PHONE = /^(\+?\d{3,19})?$/;

const guestFields = {
    name: z.string().min(1).max(80),
    phone: z.string().max(20).regex(PHONE).default(""),
    partySize: z.number().int().min(1).max(200),
    note: z.string().max(300).default("")
};

/**
 * A booking or a waiting party, made by the screen with its own id so a
 * retried save cannot write two. A booking needs its time; a waiting party
 * needs its quoted wait.
 */
export const reservationInput = z
    .preprocess(
        (raw) =>
            raw && typeof raw === "object" && typeof (raw as { name?: unknown }).name === "string"
                ? normalizeGuest(raw as { name: string; phone?: string; note?: string })
                : raw,
        z.object({
            id,
            venueId: id,
            kind: z.enum(RESERVATION_KINDS),
            ...guestFields,
            at: z.string().datetime().nullable().default(null),
            tableId: id.nullable().default(null),
            /** A whole room booked (a private event) instead of one table. */
            roomId: id.nullable().default(null),
            quotedMinutes: z.number().int().min(0).max(600).nullable().default(null)
        })
    )
    .superRefine((value, ctx) => {
        if (value.kind === "booking" && value.at === null)
            ctx.addIssue({ code: "custom", path: ["at"], message: "required" });
        if (value.tableId !== null && value.roomId !== null)
            ctx.addIssue({ code: "custom", path: ["roomId"], message: "conflict" });
        if (value.kind === "waitlist" && value.roomId !== null)
            ctx.addIssue({ code: "custom", path: ["roomId"], message: "booking" });
        if (value.kind === "waitlist" && value.quotedMinutes === null)
            ctx.addIssue({ code: "custom", path: ["quotedMinutes"], message: "required" });
    });
export type ReservationInput = z.infer<typeof reservationInput>;

/** What the stand does to a party already on the list. */
export const reservationStatusInput = z.object({
    id,
    status: z.enum(["cancelled", "noshow", "booked", "waiting"])
});
export type ReservationStatusInput = z.infer<typeof reservationStatusInput>;

/** Seats a party at a table: opens that table's check (with the id the screen made) for the party's size. */
export const seatInput = z.object({ id, tableId: id, orderId: id });
export type SeatInput = z.infer<typeof seatInput>;

/** Still to come: on the stand's list and holding its table. */
export function isOpenReservation(status: string): boolean {
    return status === "booked" || status === "waiting";
}

/** The status a party goes back to when a cancel or a no-show is undone. */
export function openStatusOf(kind: ReservationKind): ReservationStatus {
    return kind === "booking" ? "booked" : "waiting";
}

export const reservationsInput = z.object({ venueId: id.nullable() });

export interface ReservationView {
    readonly id: string;
    readonly kind: ReservationKind;
    readonly status: ReservationStatus;
    readonly name: string;
    readonly phone: string;
    readonly partySize: number;
    readonly note: string;
    /** A booking's time, ISO. */
    readonly at: string | null;
    readonly tableId: string | null;
    /** A whole room booked (a private event); absent on a copy from before. */
    readonly roomId?: string | null;
    readonly quotedMinutes: number | null;
    /** When the party joined the list (the waitlist's clock starts here). */
    readonly createdAt: string;
    readonly seatedAt: string | null;
    /** The check opened when the party sat down. */
    readonly orderId: string | null;
    /** Booked by the guest on the venue's booking page; absent on a copy from before. */
    readonly online?: boolean;
}

/** A booking as its table shows it. */
export interface TableBooking {
    readonly id: string;
    readonly name: string;
    readonly partySize: number;
    readonly at: string;
}

/**
 * The next booking held on each table: still booked, with a table, and from
 * an hour and a half before its time until half an hour after it. The
 * earliest wins when a table has two.
 */
export function heldTables(
    bookings: ReadonlyArray<
        Pick<ReservationView, "id" | "name" | "partySize" | "at" | "tableId"> & { status: string }
    >,
    now: number
): Map<string, TableBooking> {
    const held = new Map<string, TableBooking>();
    for (const b of bookings) {
        if (b.status !== "booked" || !b.tableId || !b.at) continue;
        const at = Date.parse(b.at);
        if (Number.isNaN(at) || at - HOLD_BEFORE_MS > now || at + HOLD_AFTER_MS < now) continue;
        const before = held.get(b.tableId);
        if (!before || Date.parse(before.at) > at)
            held.set(b.tableId, { id: b.id, name: b.name, partySize: b.partySize, at: b.at });
    }
    return held;
}

/**
 * A whole room's booking (a private event) as a booking of each of its
 * tables, so every table of the room is held as a table booking holds one.
 * Bookings of one table pass through as they are.
 */
export function withRoomBookings<B extends { tableId: string | null; roomId?: string | null }>(
    bookings: readonly B[],
    rooms: ReadonlyArray<{
        readonly id: string;
        readonly tables: ReadonlyArray<{ readonly id: string }>;
    }>
): B[] {
    return bookings.flatMap((b) => {
        if (b.tableId || !b.roomId) return [b];
        const room = rooms.find((r) => r.id === b.roomId);
        return room ? room.tables.map((t) => ({ ...b, tableId: t.id })) : [];
    });
}

/** A party still on the waitlist: how long they have waited and how much of the quote is left (negative: over it). */
export function waitClock(
    party: Pick<ReservationView, "createdAt" | "quotedMinutes">,
    now: number
): { waited: number; left: number | null; over: boolean } {
    const waited = Math.max(0, Math.floor((now - Date.parse(party.createdAt)) / 60_000));
    if (party.quotedMinutes === null) return { waited, left: null, over: false };
    const left = party.quotedMinutes - waited;
    return { waited, left, over: left < 0 };
}

/**
 * The wait to quote the next party: about ten minutes for each party ahead
 * plus their own, rounded up to a choice the stand offers, never past an hour.
 */
export function suggestedQuote(ahead: number): number {
    const minutes = 10 * (Math.max(0, ahead) + 1);
    return QUOTE_CHOICES.find((choice) => choice >= minutes) ?? 60;
}

/** A booking past its hold with nobody seated: shown as late so the stand can mark it a no-show. */
export function isLate(booking: Pick<ReservationView, "status" | "at">, now: number): boolean {
    return (
        booking.status === "booked" &&
        booking.at !== null &&
        Date.parse(booking.at) + 15 * 60_000 < now
    );
}

/** The stand's list: bookings by time, then the waitlist by who came first. Seated, canceled and no-shows go last. */
export function standOrder(list: readonly ReservationView[]): ReservationView[] {
    const open = (r: ReservationView) => isOpenReservation(r.status);
    const when = (r: ReservationView) =>
        Date.parse(r.kind === "booking" && r.at ? r.at : r.createdAt);
    return [...list].sort((a, b) => Number(open(b)) - Number(open(a)) || when(a) - when(b));
}

/** Tables a party can sit at: free now (no open check), not held for someone else; those with enough seats first, smallest first. */
export function tablesFor<T extends { id: string; seats: number }>(
    tables: readonly T[],
    partySize: number,
    busy: ReadonlySet<string>,
    held: ReadonlyMap<string, TableBooking>,
    reservationId: string | null
): T[] {
    return tables
        .filter((t) => !busy.has(t.id) && (!held.has(t.id) || held.get(t.id)?.id === reservationId))
        .sort(
            (a, b) =>
                Number(b.seats >= partySize) - Number(a.seats >= partySize) || a.seats - b.seats
        );
}

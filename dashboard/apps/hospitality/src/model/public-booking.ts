/**
 * Bookings from the guest's phone: what the booking page sends, and the rules
 * a request is checked against on the page and again on the server. Pure, so
 * every rule is asserted in a test.
 *
 * The guest types a day and a time on the venue's clock; the server turns them
 * into an instant with the venue's zone, so a tourist's phone in another zone
 * books the time on the venue's wall.
 */

import { z } from "zod";
import { normalizeGuest } from "./reservations";

/** 18 random bytes, base64url: the booking link's only key. */
export const BOOKING_SLUG = /^[A-Za-z0-9_-]{24}$/;

/** A booking closes this long before its time: the venue needs to see it coming. */
export const BOOKING_LEAD_MS = 30 * 60_000;
/** ...and opens this far ahead, the stand's own horizon. */
export const BOOKING_AHEAD_MS = 60 * 86_400_000;

/** The largest party a venue can let guests book themselves; above it they call. */
export const BOOKING_PARTY_CAP = 40;
export const BOOKING_PARTY_CHOICES = [2, 4, 6, 8, 10, 12, 15, 20, 30, 40] as const;

/** A guest's phone: required here, since the venue has no other way to reach them. */
const GUEST_PHONE = /^\+?\d{6,19}$/;

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The form's fields, normalized the same way on the page and on the server. */
export const bookingFields = z.object({
    name: z.string().min(1).max(80),
    phone: z.string().regex(GUEST_PHONE),
    partySize: z.number().int().min(1).max(BOOKING_PARTY_CAP),
    day: z.string().regex(DAY),
    time: z.string().regex(TIME),
    note: z.string().max(300).default("")
});
export type BookingFields = z.infer<typeof bookingFields>;

/** What the page posts: the fields, the link, and an id the page made so a retried send books once. */
export const bookingRequestInput = z.preprocess(
    (raw) => (raw && typeof raw === "object" && typeof (raw as { name?: unknown }).name === "string" ? normalizeGuest(raw as { name: string; phone?: string; note?: string }) : raw),
    bookingFields.extend({ slug: z.string().regex(BOOKING_SLUG), id: z.string().uuid() })
);
export type BookingRequest = z.infer<typeof bookingRequestInput>;

/** A manager's booking settings for one venue. */
export const bookingSettingsInput = z.object({
    venueId: z.string().uuid(),
    enabled: z.boolean(),
    maxParty: z.number().int().min(1).max(BOOKING_PARTY_CAP)
});

/** How long a party is taken to keep its seats, for counting who is there at once. */
export const BOOKING_SITTING_MS = 2 * 3_600_000;

/** A party that holds seats: when it sits down, and how many it takes. */
export interface SeatedParty {
    readonly at: number;
    readonly seats: number;
}

/**
 * Whether a party fits the venue's seats through its whole sitting: at no
 * moment of it may the booked parties and this one be more than the seats. A
 * venue with no tables drawn has no capacity to count, so everybody fits.
 */
export function fitsSeats(at: number, partySize: number, booked: readonly SeatedParty[], seats: number): boolean {
    if (seats <= 0) return true;
    // The crowd only grows when somebody arrives: now, or a later arrival inside this sitting.
    const moments = [at, ...booked.map((b) => b.at).filter((t) => t > at && t < at + BOOKING_SITTING_MS)];
    return moments.every((moment) => partySize + booked.reduce((sum, b) => (b.at <= moment && moment < b.at + BOOKING_SITTING_MS ? sum + b.seats : sum), 0) <= seats);
}

/** Why a request the form allowed cannot be booked; each one names what the guest can do. */
export type BookingRefusal = "past" | "tooSoon" | "tooFar" | "tooMany" | "full";

/**
 * The rules a request meets once its instant is known: not in the past, not
 * closer than the lead time, not further than the horizon, and a party the
 * venue takes online. Null: it can be booked.
 */
export function bookingRefusal(at: number, partySize: number, maxParty: number, now: number): BookingRefusal | null {
    if (partySize > maxParty) return "tooMany";
    if (at <= now) return "past";
    if (at - now < BOOKING_LEAD_MS) return "tooSoon";
    if (at - now > BOOKING_AHEAD_MS) return "tooFar";
    return null;
}

/** What the booking page shows before the guest types anything. */
export interface BookingPage {
    readonly venue: { readonly name: string; readonly address: string };
    readonly maxParty: number;
    /** The venue's today, "YYYY-MM-DD", the first day the date field offers. */
    readonly today: string;
    /** The last day the date field offers. */
    readonly lastDay: string;
}

/** What the server answers a request: booked, or the reason it was not. */
export type BookingAnswer = { readonly ok: true; readonly at: string } | { readonly ok: false; readonly error: BookingRefusal | "gone" | "invalid" };

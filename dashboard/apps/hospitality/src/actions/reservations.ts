"use server";

/**
 * The host stand: bookings and the waitlist. Everything here needs
 * `hospitality.use` (the stand is run by whoever is on the door), and a linked
 * device only ever reaches its own venue. Every input is validated first.
 */

import { ownVenue } from "../lib/audit";
import * as stand from "../lib/reservations";
import { resolveVenue } from "../lib/catalog";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import {
    reservationInput,
    reservationStatusInput,
    reservationsInput,
    seatInput,
    type ReservationView
} from "../model/reservations";

export interface ReservationsAnswer {
    readonly venueId: string | null;
    /** The venue's time zone. Absent on a cached copy from before. */
    readonly zone?: string;
    readonly list: ReservationView[];
    /** The floor, for the seat picker: tables, and which have an open check. */
    readonly tables: stand.SeatingTable[];
    readonly busy: string[];
    /** The rooms, for booking a whole one (a private event). Absent on a cached copy from before. */
    readonly rooms?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

export async function readReservationsAction(raw: unknown): Promise<Outcome<ReservationsAnswer>> {
    const input = reservationsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.reservations.read",
        async (user) => {
            const venue = await resolveVenue(
                user.device ? (user.venueId ?? null) : input.data.venueId, user);
            if (!venue) return { venueId: null, list: [], tables: [], busy: [], rooms: [] };
            ownVenue(user, venue.id);
            const [list, seating, zone] = await Promise.all([
                stand.readReservations(venue.id),
                stand.readSeating(venue.id),
                stand.readZone(venue.id)
            ]);
            return { venueId: venue.id, zone, list, ...seating };
        },
        "reservations"
    );
}

export async function saveReservationAction(raw: unknown): Promise<Outcome<object>> {
    const input = reservationInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.reservations.write",
        scoped(input.data, async (user) => (await stand.saveReservation(input.data, user), {}), { reservationId: input.data.id }),
        "reservations"
    );
}

export async function setReservationStatusAction(raw: unknown): Promise<Outcome<object>> {
    const input = reservationStatusInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.reservations.write",
        scoped(input.data, async (user) => (await stand.setReservationStatus(input.data, user), {}), { reservationId: input.data.id }),
        "reservations"
    );
}

export async function seatReservationAction(raw: unknown): Promise<Outcome<{ orderId: string }>> {
    const input = seatInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.reservations.write",
        scoped(input.data, async (user) => stand.seatReservation(input.data, user), { reservationId: input.data.id }),
        "reservations"
    );
}

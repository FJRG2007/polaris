/**
 * Bookings from the guest's phone: each venue's switch, link and largest
 * party, the page a link opens, and the booking it sends. No sign-in on the
 * guest side: the link's slug is the only key, it books at that venue only,
 * and only while the venue has it turned on. A booking lands on the host
 * stand's list like one taken there, marked as made online, and the stand
 * hears of it at once.
 *
 * Off until a manager turns it on: letting anyone with a link put parties on
 * the venue's list is the manager's decision.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { audit, type Actor } from "./audit";
import { zonedInstant } from "../model/clock";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { localDay } from "../model/report-ranges";
import { venueZone } from "../model/availability";
import { BOOKING_AHEAD_MS, BOOKING_SITTING_MS, BOOKING_SLUG, bookingRefusal, fitsSeats, type BookingAnswer, type BookingPage, type BookingRequest } from "../model/public-booking";

function newSlug(): string {
    return randomBytes(18).toString("base64url");
}

export interface BookingLinkView {
    readonly enabled: boolean;
    readonly maxParty: number;
    /** The address the QR and the venue's website carry, on the Polaris domain. */
    readonly link: string;
}

async function linkFor(slug: string): Promise<string> {
    const base = await host.domainService.appBaseUrl();
    return `${base.replace(/\/+$/, "")}/hospitality-link/b/${slug}`;
}

/** The venue's booking settings and link; the link is made on the first ask (two managers asking at once share it). */
export async function bookingLink(venueId: string): Promise<BookingLinkView> {
    await prisma.hospitalityVenue.updateMany({ where: { id: venueId, bookingSlug: null }, data: { bookingSlug: newSlug() } });
    const row = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { bookingEnabled: true, bookingSlug: true, bookingMaxParty: true } });
    if (!row?.bookingSlug) throw new HospitalityRefusal("orders.gone");
    return { enabled: row.bookingEnabled, maxParty: row.bookingMaxParty, link: await linkFor(row.bookingSlug) };
}

/** Turns online bookings on or off and sets the largest party; a save that changes nothing writes nothing. */
export async function setBooking(input: { venueId: string; enabled: boolean; maxParty: number }, actor: Actor): Promise<BookingLinkView> {
    await prisma.$transaction(async (tx) => {
        const now = await tx.hospitalityVenue.findUnique({ where: { id: input.venueId }, select: { bookingEnabled: true, bookingMaxParty: true } });
        if (!now) throw new HospitalityRefusal("orders.gone");
        if (now.bookingEnabled === input.enabled && now.bookingMaxParty === input.maxParty) return;
        await tx.hospitalityVenue.updateMany({ where: { id: input.venueId }, data: { bookingEnabled: input.enabled, bookingMaxParty: input.maxParty } });
        await audit(tx, actor, {
            venueId: input.venueId,
            kind: now.bookingEnabled === input.enabled ? "booking.public.party" : input.enabled ? "booking.public.on" : "booking.public.off",
            payload: { maxParty: input.maxParty }
        });
    });
    return bookingLink(input.venueId);
}

/** A new booking link: every QR or website button with the old one stops opening the page. */
export async function changeBookingLink(venueId: string, actor: Actor): Promise<BookingLinkView> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityVenue.updateMany({ where: { id: venueId }, data: { bookingSlug: newSlug() } });
        if (done.count === 0) throw new HospitalityRefusal("orders.gone");
        await audit(tx, actor, { venueId, kind: "booking.public.link" });
    });
    return bookingLink(venueId);
}

async function venueBySlug(slug: string) {
    if (!BOOKING_SLUG.test(slug)) return null;
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { bookingSlug: slug },
        select: { id: true, name: true, address: true, country: true, timeZone: true, bookingEnabled: true, bookingMaxParty: true }
    });
    return venue?.bookingEnabled ? { ...venue, bookingSlug: slug } : null;
}

/** The page behind a booking link, or null for a link that opens nothing (unknown, changed, or turned off). */
export async function readBookingPage(slug: string, now: number = Date.now()): Promise<BookingPage | null> {
    const venue = await venueBySlug(slug);
    if (!venue) return null;
    const zone = venueZone(venue);
    return {
        venue: { name: venue.name, address: venue.address },
        maxParty: venue.bookingMaxParty,
        today: localDay(now, zone),
        lastDay: localDay(now + BOOKING_AHEAD_MS, zone)
    };
}

/**
 * Whether the venue has seats left for a party at a time, counting the parties
 * booked or seated around it (a whole room booked takes all its seats). Takes
 * the venue's row first, so two guests asking for the last table at once are
 * answered one after the other. Only the booking page asks: the host stand
 * books what it decides to.
 */
async function seatsLeft(
    tx: Prisma.TransactionClient,
    venue: { id: string; bookingSlug: string },
    at: number,
    partySize: number,
    own: string
): Promise<boolean> {
    await tx.hospitalityVenue.updateMany({ where: { id: venue.id }, data: { bookingSlug: venue.bookingSlug } });
    const [rooms, rows] = await Promise.all([
        tx.hospitalityRoom.findMany({ where: { venueId: venue.id }, select: { id: true, tables: { select: { seats: true } } }, take: 50 }),
        tx.hospitalityReservation.findMany({
            where: {
                venueId: venue.id,
                kind: "booking",
                status: { in: ["booked", "seated"] },
                at: { gt: new Date(at - BOOKING_SITTING_MS), lt: new Date(at + BOOKING_SITTING_MS) },
                id: { not: own }
            },
            select: { at: true, partySize: true, roomId: true },
            take: 500
        })
    ]);
    const seatsOf = new Map(rooms.map((r) => [r.id, r.tables.reduce((sum, t) => sum + t.seats, 0)]));
    const booked = rows.map((r) => ({ at: r.at!.getTime(), seats: Math.max(r.partySize, (r.roomId && seatsOf.get(r.roomId)) || 0) }));
    return fitsSeats(at, partySize, booked, [...seatsOf.values()].reduce((sum, n) => sum + n, 0));
}

/**
 * Books a guest's request. The page's id makes it idempotent: the same id
 * again answers booked and writes nothing. The time is read on the venue's
 * clock and checked against the venue's rules here, whatever the page let
 * through.
 */
export async function submitBooking(input: BookingRequest, now: number = Date.now()): Promise<BookingAnswer> {
    const venue = await venueBySlug(input.slug);
    if (!venue) return { ok: false, error: "gone" };
    const at = zonedInstant(input.day, input.time, venueZone(venue));
    if (at === null) return { ok: false, error: "invalid" };
    const already = await prisma.hospitalityReservation.findUnique({ where: { id: input.id }, select: { venueId: true, at: true, source: true, status: true, name: true, phone: true, partySize: true, note: true } });
    // An id from anywhere else books nothing.
    if (already && (already.venueId !== venue.id || already.source !== "online" || !already.at)) return { ok: false, error: "invalid" };
    // A retry of this page's own send.
    const same = already && already.at!.getTime() === at && already.partySize === input.partySize && already.name === input.name && already.phone === input.phone && already.note === input.note;
    if (same) return { ok: true, at: already.at!.toISOString() };
    const refused = bookingRefusal(at, input.partySize, venue.bookingMaxParty, now);
    if (refused) return { ok: false, error: refused };
    const actor: Actor = { id: input.id, name: `${input.name} (online)`, device: true, venueId: venue.id };
    // Sent again changed, after an answer that never came: the guest's correction, never "booked" at the old time.
    if (already) {
        const changed = await prisma.$transaction(async (tx) => {
            if (!(await seatsLeft(tx, venue, at, input.partySize, input.id))) return "full" as const;
            const done = await tx.hospitalityReservation.updateMany({
                where: { id: input.id, status: "booked" },
                data: { name: input.name, phone: input.phone, partySize: input.partySize, note: input.note, at: new Date(at) }
            });
            if (done.count > 0) await audit(tx, actor, { venueId: venue.id, subjectId: input.id, kind: "reservation.online", payload: { partySize: input.partySize, at: new Date(at).toISOString(), changed: true } });
            return done.count > 0;
        });
        if (changed === "full") return { ok: false, error: "full" };
        if (!changed) return { ok: false, error: "invalid" };
        publishHospitalityChange({ venueId: venue.id, actorId: actor.id, topic: "floor" });
        return { ok: true, at: new Date(at).toISOString() };
    }
    const made = await prisma.$transaction(async (tx) => {
        if (!(await seatsLeft(tx, venue, at, input.partySize, input.id))) return "full" as const;
        const created = await tx.hospitalityReservation.createMany({
            data: [{ id: input.id, venueId: venue.id, kind: "booking", status: "booked", source: "online", name: input.name, phone: input.phone, partySize: input.partySize, note: input.note, at: new Date(at), byName: "" }],
            skipDuplicates: true
        });
        if (created.count === 0) return false;
        await audit(tx, actor, { venueId: venue.id, subjectId: input.id, kind: "reservation.online", payload: { partySize: input.partySize, at: new Date(at).toISOString() } });
        return true;
    });
    if (made === "full") return { ok: false, error: "full" };
    if (made) publishHospitalityChange({ venueId: venue.id, actorId: actor.id, topic: "floor" });
    return { ok: true, at: new Date(at).toISOString() };
}

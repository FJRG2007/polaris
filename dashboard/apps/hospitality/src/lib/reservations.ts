/**
 * The host stand: bookings and the waitlist. A save is idempotent by the id the
 * screen made, a status change only moves a party that is still where the
 * screen saw it, and seating opens the table's check with the party's size and
 * marks the party seated - a retry of any of them changes nothing twice.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { openOrder } from "./orders";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { audit, LIVE, ownVenue, type Actor } from "./audit";
import { venueFilter } from "./shelf";
import { venueZone } from "../model/availability";
import * as rules from "../model/reservations";

/** The waitlist the stand shows: parties that joined in the last twelve hours. */
const WAITLIST_FOR_MS = 12 * 3_600_000;
/** Bookings shown: from twelve hours ago to sixty days ahead. */
const BOOKINGS_BACK_MS = 12 * 3_600_000;
const BOOKINGS_AHEAD_MS = 60 * 86_400_000;

const VIEW = {
    id: true,
    kind: true,
    status: true,
    name: true,
    phone: true,
    partySize: true,
    note: true,
    at: true,
    tableId: true,
    roomId: true,
    quotedMinutes: true,
    createdAt: true,
    seatedAt: true,
    orderId: true,
    source: true
} as const;

type Row = {
    id: string;
    kind: string;
    status: string;
    name: string;
    phone: string;
    partySize: number;
    note: string;
    at: Date | null;
    tableId: string | null;
    roomId?: string | null;
    quotedMinutes: number | null;
    createdAt: Date;
    seatedAt: Date | null;
    orderId: string | null;
    source?: string;
};

function viewOf(r: Row): rules.ReservationView {
    return {
        id: r.id,
        kind: r.kind === "waitlist" ? "waitlist" : "booking",
        status: r.status as rules.ReservationStatus,
        name: r.name,
        phone: r.phone,
        partySize: r.partySize,
        note: r.note,
        at: r.at?.toISOString() ?? null,
        tableId: r.tableId,
        roomId: r.roomId ?? null,
        quotedMinutes: r.quotedMinutes,
        createdAt: r.createdAt.toISOString(),
        seatedAt: r.seatedAt?.toISOString() ?? null,
        orderId: r.orderId,
        online: r.source === "online"
    };
}

/** The stand's list: bookings from this morning on, and today's waitlist. Bounded both ways. */
export async function readReservations(
    venueId: string,
    now = Date.now()
): Promise<rules.ReservationView[]> {
    const rows = await prisma.hospitalityReservation.findMany({
        where: {
            venueId,
            OR: [
                {
                    kind: "booking",
                    at: {
                        gte: new Date(now - BOOKINGS_BACK_MS),
                        lte: new Date(now + BOOKINGS_AHEAD_MS)
                    }
                },
                { kind: "waitlist", createdAt: { gte: new Date(now - WAITLIST_FOR_MS) } }
            ]
        },
        orderBy: [{ at: "asc" }, { createdAt: "asc" }],
        select: VIEW,
        take: 500
    });
    return rows.map(viewOf);
}

/** The zone the venue's bookings are read and typed in. */
export async function readZone(venueId: string): Promise<string> {
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { timeZone: true, country: true }
    });
    return venueZone(venue ?? {});
}

export interface SeatingTable {
    readonly id: string;
    readonly name: string;
    readonly seats: number;
    readonly room: string;
}

/** What the seat picker needs: every table of the venue, and the ones with an open check. */
export async function readSeating(
    venueId: string
): Promise<{ tables: SeatingTable[]; busy: string[]; rooms: Array<{ id: string; name: string }> }> {
    const [rooms, open] = await Promise.all([
        prisma.hospitalityRoom.findMany({
            where: { venueId },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            select: {
                id: true,
                name: true,
                tables: {
                    orderBy: { createdAt: "asc" },
                    select: { id: true, name: true, seats: true }
                }
            },
            take: 50
        }),
        prisma.hospitalityOrder.findMany({
            where: { venueId, status: { in: LIVE }, tableId: { not: null } },
            select: { tableId: true },
            take: 500
        })
    ]);
    return {
        tables: rooms.flatMap((room) =>
            room.tables.map((t) => ({ id: t.id, name: t.name, seats: t.seats, room: room.name }))
        ),
        busy: open.flatMap((o) => (o.tableId ? [o.tableId] : [])),
        // A whole room can be booked (a private event).
        rooms: rooms.map((room) => ({ id: room.id, name: room.name }))
    };
}

async function tableOfVenue(tableId: string | null, venueId: string): Promise<void> {
    if (!tableId) return;
    const table = await prisma.hospitalityTable.findFirst({
        where: { id: tableId, room: { venueId } },
        select: { id: true }
    });
    if (!table) throw new HospitalityRefusal("orders.tableGone");
}

/**
 * Takes a booking or a waiting party, or saves changes to one still to come.
 * The same id again with the same values writes nothing; a party already
 * seated, canceled or marked a no-show is not edited.
 */
export async function saveReservation(input: rules.ReservationInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    await tableOfVenue(input.tableId, input.venueId);
    if (
        input.roomId &&
        !(await prisma.hospitalityRoom.findFirst({
            where: { id: input.roomId, venueId: input.venueId },
            select: { id: true }
        }))
    )
        throw new HospitalityRefusal("floor.roomGone");
    const fields = {
        name: input.name,
        phone: input.phone,
        partySize: input.partySize,
        note: input.note,
        at: input.kind === "booking" && input.at ? new Date(input.at) : null,
        tableId: input.tableId,
        roomId: input.kind === "booking" ? input.roomId : null,
        quotedMinutes: input.kind === "waitlist" ? input.quotedMinutes : null
    };
    const changed = await prisma.$transaction(async (tx) => {
        const made = await tx.hospitalityReservation.createMany({
            data: [
                {
                    id: input.id,
                    venueId: input.venueId,
                    kind: input.kind,
                    status: rules.openStatusOf(input.kind),
                    byName: actor.name,
                    ...fields
                }
            ],
            skipDuplicates: true
        });
        if (made.count > 0) {
            await audit(tx, actor, {
                venueId: input.venueId,
                subjectId: input.id,
                kind: "reservation.add",
                payload: {
                    kind: input.kind,
                    partySize: input.partySize,
                    at: fields.at?.toISOString() ?? null,
                    tableId: input.tableId,
                    roomId: fields.roomId
                }
            });
            return true;
        }
        const stored = await tx.hospitalityReservation.findUnique({
            where: { id: input.id },
            select: { ...VIEW, venueId: true }
        });
        if (!stored || stored.venueId !== input.venueId || stored.kind !== input.kind)
            throw new HospitalityRefusal("reservations.gone");
        const same =
            stored.name === fields.name &&
            stored.phone === fields.phone &&
            stored.partySize === fields.partySize &&
            stored.note === fields.note &&
            (stored.at?.getTime() ?? null) === (fields.at?.getTime() ?? null) &&
            stored.tableId === fields.tableId &&
            (stored.roomId ?? null) === fields.roomId &&
            stored.quotedMinutes === fields.quotedMinutes;
        // Sent again unchanged changes nothing, even once the party has sat down.
        if (same) return false;
        if (!rules.isOpenReservation(stored.status))
            throw new HospitalityRefusal("reservations.closed");
        const done = await tx.hospitalityReservation.updateMany({
            where: { id: input.id, status: { in: ["booked", "waiting"] } },
            data: fields
        });
        if (done.count === 0) throw new HospitalityRefusal("reservations.closed");
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: input.id,
            kind: "reservation.edit",
            payload: {
                partySize: fields.partySize,
                at: fields.at?.toISOString() ?? null,
                tableId: fields.tableId,
                roomId: fields.roomId
            }
        });
        return true;
    });
    if (changed)
        publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
}

async function partyOf(id: string, actor: Actor) {
    const row = await prisma.hospitalityReservation.findUnique({
        where: { id },
        select: {
            id: true,
            venueId: true,
            kind: true,
            status: true,
            partySize: true,
            tableId: true,
            orderId: true
        }
    });
    if (!row) throw new HospitalityRefusal("reservations.gone");
    ownVenue(actor, row.venueId);
    return {
        ...row,
        kind: (row.kind === "waitlist" ? "waitlist" : "booking") as rules.ReservationKind
    };
}

/**
 * Cancels a party or marks it a no-show, or (back to booked / waiting) undoes
 * that. Moves only a party in the state the screen saw, so a second tap or a
 * replay is a no-op, and a seated party is never moved.
 */
export async function setReservationStatus(
    input: rules.ReservationStatusInput,
    actor: Actor
): Promise<void> {
    const row = await partyOf(input.id, actor);
    const reopening = input.status === "booked" || input.status === "waiting";
    if (reopening && input.status !== rules.openStatusOf(row.kind))
        throw new HospitalityRefusal("reservations.wrongStatus");
    if (row.status === input.status) return;
    if (row.status === "seated") throw new HospitalityRefusal("reservations.closed");
    const from = reopening ? ["cancelled", "noshow"] : ["booked", "waiting"];
    const changed = await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityReservation.updateMany({
            where: { id: row.id, status: { in: from } },
            data: { status: input.status }
        });
        if (done.count > 0)
            await audit(tx, actor, {
                venueId: row.venueId,
                subjectId: row.id,
                kind: `reservation.${input.status}`,
                payload: { was: row.status }
            });
        return done.count > 0;
    });
    if (changed)
        publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "floor" });
}

/**
 * Seats a party: opens the table's check (with the id the screen made, the
 * party's size as covers) and marks the party seated. A retry answers the same
 * check; a table someone else has just sat at is refused, and nothing is
 * marked, so the stand can pick another.
 */
export async function seatReservation(
    input: rules.SeatInput,
    actor: Actor
): Promise<{ orderId: string }> {
    const row = await partyOf(input.id, actor);
    if (row.status === "seated") {
        if (row.orderId === input.orderId) return { orderId: input.orderId };
        throw new HospitalityRefusal("reservations.closed");
    }
    if (!rules.isOpenReservation(row.status)) throw new HospitalityRefusal("reservations.closed");
    const orderId = await openOrder(
        {
            id: input.orderId,
            venueId: row.venueId,
            tableId: input.tableId,
            label: "",
            covers: row.partySize,
            takeaway: false
        },
        actor
    );
    if (orderId !== input.orderId) throw new HospitalityRefusal("reservations.tableBusy");
    const seated = await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityReservation.updateMany({
            where: { id: row.id, status: { in: ["booked", "waiting"] } },
            data: { status: "seated", tableId: input.tableId, orderId, seatedAt: new Date() }
        });
        if (done.count > 0) {
            await audit(tx, actor, {
                venueId: row.venueId,
                subjectId: row.id,
                orderId,
                kind: "reservation.seated",
                payload: { tableId: input.tableId, partySize: row.partySize }
            });
            return true;
        }
        const now = await tx.hospitalityReservation.findUnique({ where: { id: row.id }, select: { orderId: true } });
        if (now?.orderId === orderId) return true;
        // Another stand seated them elsewhere meanwhile: the check just opened here goes, the table stays free.
        await tx.hospitalityOrder.updateMany({ where: { id: orderId, status: "open", lines: { none: {} } }, data: { status: "void", closedAt: new Date() } });
        return false;
    });
    publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "floor" });
    if (!seated) throw new HospitalityRefusal("reservations.closed");
    return { orderId };
}

/** Most parties one page of the API carries. */
export const RESERVATION_PAGE_MAX = 200;

/**
 * Bookings and waiting parties, oldest change first, a page at a time: what
 * a booking system reads back to stay in step with the stand. `from`/`to`
 * bound a booking's time (a waiting party has none and is left out by them).
 */
export async function readReservationPage(query: {
    venueId: string | null;
    /** The key's owner; only the venues on their shelf are read. */
    userId: string;
    status: string | null;
    from: string | null;
    to: string | null;
    updatedSince: string | null;
    take: number;
    after: { t: string; i: string } | null;
}): Promise<{
    reservations: Array<rules.ReservationView & { venueId: string; updatedAt: string }>;
    more: boolean;
}> {
    const after = query.after ? new Date(query.after.t) : null;
    const venue = await venueFilter(query.venueId, query.userId);
    const rows = await prisma.hospitalityReservation.findMany({
        where: {
            AND: [
                {
                    ...venue,
                    ...(query.status ? { status: query.status } : {}),
                    ...(query.updatedSince
                        ? { updatedAt: { gte: new Date(query.updatedSince) } }
                        : {}),
                    ...(query.from || query.to
                        ? {
                              at: {
                                  ...(query.from ? { gte: new Date(query.from) } : {}),
                                  ...(query.to ? { lt: new Date(query.to) } : {})
                              }
                          }
                        : {})
                },
                after && query.after
                    ? {
                          OR: [
                              { updatedAt: { gt: after } },
                              { updatedAt: after, id: { gt: query.after.i } }
                          ]
                      }
                    : {}
            ]
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        select: { ...VIEW, venueId: true, updatedAt: true },
        take: query.take + 1
    });
    return {
        reservations: rows.slice(0, query.take).map((r) => ({
            ...viewOf(r),
            venueId: r.venueId,
            updatedAt: r.updatedAt.toISOString()
        })),
        more: rows.length > query.take
    };
}

/** Where a party is, for a caller that made it with its own id: its venue, or null when there is none. */
export async function reservationVenue(id: string): Promise<string | null> {
    const row = await prisma.hospitalityReservation.findUnique({
        where: { id },
        select: { venueId: true }
    });
    return row?.venueId ?? null;
}

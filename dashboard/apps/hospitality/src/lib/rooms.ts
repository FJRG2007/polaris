/**
 * A venue's rooms: a manager adds one (empty, or with another room's tables),
 * puts them in order and deletes one. A room whose tables still have an open
 * check is never deleted, and a venue always keeps one room. Each change is
 * audited in the transaction that makes it.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { audit, LIVE, ownVenue, type Actor } from "./audit";
import { venueOnShelf } from "./shelf";
import { venueZone } from "../model/availability";
import {
    businessMonthDay,
    cleansAfterPaying,
    roomOpen,
    ROOM_SERVICES,
    type RoomService,
    type RoomSettingsInput
} from "../model/venue-scenarios";
import {
    MAX_ROOMS,
    type AddRoomInput,
    type DeleteRoomInput,
    type OrderRoomsInput
} from "../model/room-schemas";

/** Adds a room after the venue's last one. Adding the same id again changes nothing. */
export async function addRoom(input: AddRoomInput, actor: Actor): Promise<string> {
    ownVenue(actor, input.venueId);
    await venueOnShelf(actor, input.venueId);
    const [venue, rooms, again] = await Promise.all([
        prisma.hospitalityVenue.findUnique({ where: { id: input.venueId }, select: { id: true } }),
        prisma.hospitalityRoom.findMany({
            where: { venueId: input.venueId },
            orderBy: { position: "desc" },
            select: { position: true },
            take: MAX_ROOMS
        }),
        prisma.hospitalityRoom.findUnique({ where: { id: input.id }, select: { venueId: true } })
    ]);
    if (!venue) throw new HospitalityRefusal("floor.roomGone");
    if (again) {
        if (again.venueId !== input.venueId) throw new HospitalityRefusal("floor.roomGone");
        return input.id;
    }
    if (rooms.length >= MAX_ROOMS)
        throw new HospitalityRefusal("floor.tooManyRooms", { count: MAX_ROOMS });
    const source = input.copyFrom
        ? await prisma.hospitalityRoom.findFirst({
              where: { id: input.copyFrom, venueId: input.venueId },
              select: {
                  tables: {
                      orderBy: { createdAt: "asc" },
                      select: {
                          name: true,
                          x: true,
                          y: true,
                          width: true,
                          height: true,
                          shape: true,
                          seats: true
                      }
                  }
              }
          })
        : null;
    if (input.copyFrom && !source) throw new HospitalityRefusal("floor.roomGone");
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityRoom.create({
            data: {
                id: input.id,
                venueId: input.venueId,
                name: input.name,
                position: (rooms[0]?.position ?? 0) + 1,
                ...(source && source.tables.length ? { tables: { create: source.tables } } : {})
            },
            select: { id: true }
        });
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: input.id,
            kind: "room.add",
            payload: {
                name: input.name,
                copyFrom: input.copyFrom,
                tables: source?.tables.length ?? 0
            }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
    return input.id;
}

/** Puts the rooms in the order given, which has to name every room the venue has. */
export async function orderRooms(input: OrderRoomsInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    await venueOnShelf(actor, input.venueId);
    const rooms = await prisma.hospitalityRoom.findMany({
        where: { venueId: input.venueId },
        select: { id: true },
        take: MAX_ROOMS + 1
    });
    const known = new Set(rooms.map((r) => r.id));
    if (rooms.length !== input.roomIds.length || input.roomIds.some((id) => !known.has(id)))
        throw new HospitalityRefusal("floor.roomsChanged");
    await prisma.$transaction(async (tx) => {
        for (const [position, id] of input.roomIds.entries()) {
            await tx.hospitalityRoom.update({
                where: { id },
                data: { position },
                select: { id: true }
            });
        }
        await audit(tx, actor, {
            venueId: input.venueId,
            kind: "room.order",
            payload: { roomIds: input.roomIds }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
}

/**
 * Deletes a room and its tables. Refused while one of its tables has an open
 * check (naming that table), and for the venue's last room. Paid checks keep
 * their totals: they never pointed at the room, only at the table's id.
 */
export async function deleteRoom(input: DeleteRoomInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    await venueOnShelf(actor, input.venueId);
    const [room, others] = await Promise.all([
        prisma.hospitalityRoom.findFirst({
            where: { id: input.roomId, venueId: input.venueId },
            select: { id: true, name: true, tables: { select: { id: true, name: true } } }
        }),
        prisma.hospitalityRoom.count({
            where: { venueId: input.venueId, id: { not: input.roomId } }
        })
    ]);
    if (!room) throw new HospitalityRefusal("floor.roomGone");
    if (others === 0) throw new HospitalityRefusal("floor.lastRoom");
    await prisma.$transaction(async (tx) => {
        // Checked inside the transaction, right before the delete, so a check opened meanwhile is seen.
        const open = room.tables.length
            ? await tx.hospitalityOrder.findFirst({
                  where: {
                      venueId: input.venueId,
                      status: { in: LIVE },
                      tableId: { in: room.tables.map((x) => x.id) }
                  },
                  select: { tableId: true }
              })
            : null;
        if (open) {
            const table = room.tables.find((x) => x.id === open.tableId)?.name ?? "";
            throw new HospitalityRefusal("floor.roomBusy", { table });
        }
        await tx.hospitalityRoom.delete({ where: { id: room.id }, select: { id: true } });
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: room.id,
            kind: "room.delete",
            payload: { name: room.name, tables: room.tables.map((x) => x.name) }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
}

export interface RoomSettingsView {
    readonly id: string;
    readonly name: string;
    readonly areaId: string | null;
    readonly areaName: string;
    readonly tables: number;
    readonly service: RoomService;
    readonly closed: boolean;
    readonly seasonFrom: string | null;
    readonly seasonTo: string | null;
    /** Open today (not closed, in season), on the venue's business day. */
    readonly openNow: boolean;
}

export interface RoomsSettingsView {
    readonly rooms: RoomSettingsView[];
    /** The other venues, for a move into one of them. */
    readonly venues: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    /** How the venue serves when a room says nothing: a paid table is free at once (true) or waits to be cleaned. */
    readonly venueFreesAtOnce: boolean;
}

/** A venue's rooms as the Rooms settings page lists them. */
export async function readRoomsSettings(
    venueId: string,
    now = Date.now(),
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<RoomsSettingsView> {
    const [venue, rooms, areas, venues] = await Promise.all([
        prisma.hospitalityVenue.findFirst({
            where: { id: venueId, ...shelf },
            select: { timeZone: true, country: true, dayEndsAt: true, freeAfterPaying: true }
        }),
        prisma.hospitalityRoom.findMany({
            where: { venueId },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            select: {
                id: true,
                name: true,
                areaId: true,
                service: true,
                closed: true,
                seasonFrom: true,
                seasonTo: true,
                _count: { select: { tables: true } }
            },
            take: MAX_ROOMS
        }),
        prisma.hospitalityArea.findMany({
            where: { venueId },
            select: { id: true, name: true },
            take: 100
        }),
        prisma.hospitalityVenue.findMany({
            where: { id: { not: venueId }, archivedAt: null, ...shelf },
            select: { id: true, name: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 500
        })
    ]);
    if (!venue) throw new HospitalityRefusal("floor.roomGone");
    const day = businessMonthDay(now, venueZone(venue), venue.dayEndsAt);
    const areaName = new Map(areas.map((a) => [a.id, a.name]));
    return {
        rooms: rooms.map((r) => ({
            id: r.id,
            name: r.name,
            areaId: r.areaId,
            areaName: r.areaId ? (areaName.get(r.areaId) ?? "") : "",
            tables: r._count.tables,
            service: (ROOM_SERVICES as readonly string[]).includes(r.service)
                ? (r.service as RoomService)
                : "",
            closed: r.closed,
            seasonFrom: r.seasonFrom,
            seasonTo: r.seasonTo,
            openNow: roomOpen(r, day)
        })),
        venues,
        venueFreesAtOnce: venue.freeAfterPaying
    };
}

/** How a room serves and when it is open. A room with a check open can be closed: its checks stay on the floor until paid. */
export async function setRoomSettings(input: RoomSettingsInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    await venueOnShelf(actor, input.venueId);
    const room = await prisma.hospitalityRoom.findFirst({
        where: { id: input.roomId, venueId: input.venueId },
        select: { id: true, service: true, closed: true, seasonFrom: true, seasonTo: true }
    });
    if (!room) throw new HospitalityRefusal("floor.roomGone");
    const data = {
        service: input.service,
        closed: input.closed,
        seasonFrom: input.seasonFrom,
        seasonTo: input.seasonTo
    };
    if (
        room.service === data.service &&
        room.closed === data.closed &&
        room.seasonFrom === data.seasonFrom &&
        room.seasonTo === data.seasonTo
    )
        return;
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityRoom.update({ where: { id: room.id }, data, select: { id: true } });
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: room.id,
            kind: "room.settings",
            payload: {
                before: {
                    service: room.service,
                    closed: room.closed,
                    seasonFrom: room.seasonFrom,
                    seasonTo: room.seasonTo
                },
                after: data
            }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
}

/**
 * The guests of `tableId` left (paid, or walked out): the table waits to be
 * cleaned, unless its room is a bar or, when the room says nothing, its venue
 * frees a paid table at once (model/venue-scenarios cleansAfterPaying).
 */
export async function leaveTable(
    tx: Prisma.TransactionClient,
    tableId: string | null,
    venueFreesAtOnce: boolean | null | undefined
): Promise<void> {
    if (!tableId) return;
    // One write, decided where the row is: the rooms that wait to be cleaned are the dining rooms,
    // and the rooms that say nothing when the venue waits (cleansAfterPaying, as a filter).
    const waits = cleansAfterPaying(venueFreesAtOnce, "")
        ? { service: { not: "counter" } }
        : { service: "table" };
    await tx.hospitalityTable.updateMany({
        where: { id: tableId, room: waits },
        data: { dirtySince: new Date() }
    });
}

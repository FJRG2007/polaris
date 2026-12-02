/**
 * A venue's rooms: a manager adds one (empty, or with another room's tables),
 * puts them in order and deletes one. A room whose tables still have an open
 * check is never deleted, and a venue always keeps one room. Each change is
 * audited in the transaction that makes it.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { audit, LIVE, ownVenue, type Actor } from "./audit";
import { MAX_ROOMS, type AddRoomInput, type DeleteRoomInput, type OrderRoomsInput } from "../model/room-schemas";

/** Adds a room after the venue's last one. Adding the same id again changes nothing. */
export async function addRoom(input: AddRoomInput, actor: Actor): Promise<string> {
    ownVenue(actor, input.venueId);
    const [venue, rooms, again] = await Promise.all([
        prisma.hospitalityVenue.findUnique({ where: { id: input.venueId }, select: { id: true } }),
        prisma.hospitalityRoom.findMany({ where: { venueId: input.venueId }, orderBy: { position: "desc" }, select: { position: true }, take: MAX_ROOMS }),
        prisma.hospitalityRoom.findUnique({ where: { id: input.id }, select: { venueId: true } })
    ]);
    if (!venue) throw new HospitalityRefusal("floor.roomGone");
    if (again) {
        if (again.venueId !== input.venueId) throw new HospitalityRefusal("floor.roomGone");
        return input.id;
    }
    if (rooms.length >= MAX_ROOMS) throw new HospitalityRefusal("floor.tooManyRooms", { count: MAX_ROOMS });
    const source = input.copyFrom
        ? await prisma.hospitalityRoom.findFirst({
            where: { id: input.copyFrom, venueId: input.venueId },
            select: { tables: { orderBy: { createdAt: "asc" }, select: { name: true, x: true, y: true, width: true, height: true, shape: true, seats: true } } }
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
            payload: { name: input.name, copyFrom: input.copyFrom, tables: source?.tables.length ?? 0 }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
    return input.id;
}

/** Puts the rooms in the order given, which has to name every room the venue has. */
export async function orderRooms(input: OrderRoomsInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    const rooms = await prisma.hospitalityRoom.findMany({ where: { venueId: input.venueId }, select: { id: true }, take: MAX_ROOMS + 1 });
    const known = new Set(rooms.map((r) => r.id));
    if (rooms.length !== input.roomIds.length || input.roomIds.some((id) => !known.has(id))) throw new HospitalityRefusal("floor.roomsChanged");
    await prisma.$transaction(async (tx) => {
        for (const [position, id] of input.roomIds.entries()) {
            await tx.hospitalityRoom.update({ where: { id }, data: { position }, select: { id: true } });
        }
        await audit(tx, actor, { venueId: input.venueId, kind: "room.order", payload: { roomIds: input.roomIds } });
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
    const [room, others] = await Promise.all([
        prisma.hospitalityRoom.findFirst({
            where: { id: input.roomId, venueId: input.venueId },
            select: { id: true, name: true, tables: { select: { id: true, name: true } } }
        }),
        prisma.hospitalityRoom.count({ where: { venueId: input.venueId, id: { not: input.roomId } } })
    ]);
    if (!room) throw new HospitalityRefusal("floor.roomGone");
    if (others === 0) throw new HospitalityRefusal("floor.lastRoom");
    await prisma.$transaction(async (tx) => {
        // Checked inside the transaction, right before the delete, so a check opened meanwhile is seen.
        const open = room.tables.length
            ? await tx.hospitalityOrder.findFirst({
                where: { venueId: input.venueId, status: { in: LIVE }, tableId: { in: room.tables.map((x) => x.id) } },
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

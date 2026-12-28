"use server";

/**
 * A venue's rooms, for managers (`hospitality.manage`): add, order, delete.
 * Renaming a room and its tables is the floor's own save. Every input is
 * validated first.
 */

import * as rooms from "../lib/rooms";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { addRoomInput, deleteRoomInput, orderRoomsInput } from "../model/room-schemas";

export async function addRoomAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = addRoomInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.floor.write", scoped(input.data, async (user) => ({ id: await rooms.addRoom(input.data, user) })));
}

export async function orderRoomsAction(raw: unknown): Promise<Outcome<object>> {
    const input = orderRoomsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.floor.write", scoped(input.data, async (user) => (await rooms.orderRooms(input.data, user), {})));
}

export async function deleteRoomAction(raw: unknown): Promise<Outcome<object>> {
    const input = deleteRoomInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.floor.write", scoped(input.data, async (user) => (await rooms.deleteRoom(input.data, user), {})));
}

/**
 * Inputs of a venue's rooms (the dining room, the terrace, the bar). A new
 * room's id is made by the device, so a retried add makes one room, not two.
 */

import { z } from "zod";

const id = z.string().uuid();

/** As many rooms as the floor reads back. */
export const MAX_ROOMS = 50;

export const roomName = z.string().trim().min(1).max(60);

export const addRoomInput = z.object({
    venueId: id,
    id,
    name: roomName,
    /** A room whose tables the new one starts with, or null for an empty room. */
    copyFrom: id.nullable().default(null)
});
export type AddRoomInput = z.infer<typeof addRoomInput>;

/** Every room of the venue, in the order the tabs show them. */
export const orderRoomsInput = z.object({
    venueId: id,
    roomIds: z
        .array(id)
        .min(1)
        .max(MAX_ROOMS)
        .refine((ids) => new Set(ids).size === ids.length)
});
export type OrderRoomsInput = z.infer<typeof orderRoomsInput>;

export const deleteRoomInput = z.object({ venueId: id, roomId: id });
export type DeleteRoomInput = z.infer<typeof deleteRoomInput>;

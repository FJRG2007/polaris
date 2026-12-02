"use server";

/**
 * A venue's rooms as places of their own, for managers (`hospitality.manage`):
 * how each room serves and when it is open, and rooms moved to another venue
 * (a preview first, the move, the list of moves and Undo). Every input is
 * validated first.
 */

import * as rooms from "../lib/rooms";
import * as moves from "../lib/venue-moves";
import * as scenarios from "../model/venue-scenarios";
import { invalid, outcome, type Outcome } from "../lib/outcome";

export async function readRoomsSettingsAction(
    raw: unknown
): Promise<Outcome<{ view: rooms.RoomsSettingsView; moves: moves.MoveView[] }>> {
    const input = scenarios.movesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => {
        const [view, list] = await Promise.all([
            rooms.readRoomsSettings(input.data.venueId),
            moves.listMoves(input.data.venueId)
        ]);
        return { view, moves: list };
    });
}

export async function setRoomSettingsAction(raw: unknown): Promise<Outcome<object>> {
    const input = scenarios.roomSettingsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.manage",
        async (user) => (await rooms.setRoomSettings(input.data, user), {})
    );
}

export async function previewMoveRoomsAction(
    raw: unknown
): Promise<Outcome<{ preview: moves.MovePreview }>> {
    const input = scenarios.movePreviewInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => ({
        preview: await moves.previewMove(input.data)
    }));
}

export async function moveRoomsAction(raw: unknown): Promise<Outcome<{ venueId: string }>> {
    const input = scenarios.moveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async (user) => moves.moveRooms(input.data, user));
}

export async function undoMoveRoomsAction(raw: unknown): Promise<Outcome<object>> {
    const input = scenarios.undoMoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.manage",
        async (user) => (await moves.undoMove(input.data, user), {})
    );
}

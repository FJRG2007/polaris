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
import { scoped } from "../lib/reach";
import { openVenueShelf, venueShelfWhere } from "../lib/shelf";

type Archived = { id: string; name: string; archivedAt: string | null };

export async function readRoomsSettingsAction(
    raw: unknown
): Promise<
    Outcome<{ view: rooms.RoomsSettingsView; moves: moves.MoveView[]; archived: Archived[] }>
> {
    const input = scenarios.movesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", async (user) => {
        const shelf = venueShelfWhere(await openVenueShelf(user));
        const [view, list, archived] = await Promise.all([
            rooms.readRoomsSettings(input.data.venueId, Date.now(), shelf),
            moves.listMoves(input.data.venueId),
            moves.listArchivedVenues(shelf)
        ]);
        return {
            view,
            moves: list,
            archived: archived.map((v) => ({
                ...v,
                archivedAt: v.archivedAt?.toISOString() ?? null
            }))
        };
    });
}

/** Archives a venue a merge left empty: out of the pickers and new sales, its history kept. */
export async function archiveVenueAction(raw: unknown): Promise<Outcome<object>> {
    const input = scenarios.archiveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await moves.archiveVenue(input.data.venueId, user), {}))
    );
}

export async function unarchiveVenueAction(raw: unknown): Promise<Outcome<object>> {
    const input = scenarios.archiveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await moves.unarchiveVenue(input.data.venueId, user), {}))
    );
}

export async function setRoomSettingsAction(raw: unknown): Promise<Outcome<object>> {
    const input = scenarios.roomSettingsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.floor.write",
        scoped(input.data, async (user) => (await rooms.setRoomSettings(input.data, user), {}))
    );
}

export async function previewMoveRoomsAction(
    raw: unknown
): Promise<Outcome<{ preview: moves.MovePreview }>> {
    const input = scenarios.movePreviewInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.floor.write", scoped(input.data, async (user) => {
        await moves.moveOnShelf(input.data, user);
        return { preview: await moves.previewMove(input.data) };
    }));
}

export async function moveRoomsAction(raw: unknown): Promise<Outcome<{ venueId: string }>> {
    const input = scenarios.moveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.floor.write", scoped(input.data, async (user) => moves.moveRooms(input.data, user)));
}

export async function undoMoveRoomsAction(raw: unknown): Promise<Outcome<object>> {
    const input = scenarios.undoMoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.floor.write",
        scoped(input.data, async (user) => (await moves.undoMove(input.data, user), {}), { moveId: input.data.moveId })
    );
}

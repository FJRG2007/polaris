/**
 * Who may have this server search MyInstants and fetch its files.
 *
 * Two doors, one per place the search is offered: the add-sound dialog of a
 * space's settings, held to running the space because a search there is the
 * first half of adding a sound to it; and a call's soundboard, held to an
 * admitted seat in that call, because a search there is the first half of
 * playing a sound to it - the play itself checks every soundboard rule again.
 *
 * Server-only.
 */

import { seatForUser } from "./meetings";
import { requireSpace, ChatAccessError } from "./access";

export interface MyInstantsScope {
    readonly spaceId?: string;
    readonly meetingId?: string;
}

/** Throws a `ChatAccessError` naming why, or returns when the door is open. */
export async function requireMyInstantsScope(userId: string, scope: MyInstantsScope): Promise<void> {
    if (scope.spaceId) {
        await requireSpace({ id: userId }, scope.spaceId, "admin");
        return;
    }
    const seat = scope.meetingId ? await seatForUser(userId, scope.meetingId) : null;
    if (!seat || seat.admission !== "admitted") throw new ChatAccessError({ key: "errors.notInCall" });
}

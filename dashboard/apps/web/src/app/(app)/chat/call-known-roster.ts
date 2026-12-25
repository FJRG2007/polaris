/**
 * Who this page already knows is in a conversation's call, for the moment before
 * the call's own roster has been read.
 *
 * The screen a call is joined from has just drawn those people - the preview, the
 * voice room, the rail - and the call screen started from nothing: the reader's
 * tile alone until a read of the roster came back. What was drawn outside is
 * drawn inside from the first frame, and the roster replaces it.
 *
 * No runtime imports, so the rules can be checked without a call.
 */

import type { MeetingView, VoicePresence } from "@/lib/chat/meetings";

interface Known {
    /** The call they are in, where the answer named it. */
    readonly meetingId: string | null;
    readonly people: readonly VoicePresence[];
}

const known = new Map<string, Known>();

/** Keep the latest answer about a conversation's call; nobody there drops it. */
export function noteCallPeople(
    channelId: string,
    people: readonly VoicePresence[],
    meetingId: string | null = null
): void {
    if (people.length === 0) known.delete(channelId);
    else known.set(channelId, { meetingId, people });
}

/**
 * The roster to draw until the real one arrives, or null when nothing is known.
 *
 * The reader's own seat is left out: their tile is drawn anyway, and before the
 * server has named this browser's seat it would be drawn a second time. Nothing
 * here grants anything - no host, no moderation, no guest link.
 */
export function knownMeeting(
    meetingId: string,
    channelId: string,
    viewerId: string
): MeetingView | null {
    const entry = known.get(channelId);
    if (!entry || (entry.meetingId !== null && entry.meetingId !== meetingId)) return null;
    const others = entry.people.filter((person) => person.userId !== viewerId);
    if (others.length === 0) return null;
    const now = new Date().toISOString();
    return {
        id: meetingId,
        channelId,
        hostId: "",
        title: "",
        startedAt: now,
        ended: false,
        guestToken: null,
        approveGuests: false,
        requireAccount: false,
        scheduledAt: null,
        standalone: false,
        mayModerate: false,
        participants: others.map((person) => ({
            id: person.id,
            userId: person.userId,
            name: person.name,
            admission: "admitted",
            guest: person.userId === null,
            joinedAt: now,
            serverMuted: person.serverMuted,
            serverDeafened: person.serverDeafened,
            audience: person.audience
        }))
    };
}

/**
 * Whether somebody may still have a call on their TV: they are in it, on a seat
 * that is live, may still read the conversation it is in, and have not been
 * deafened by a moderator - a TV must not play them what their own seat may not.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { channelAccess } from "@/lib/chat/access";
import { callEncrypted } from "@/lib/chat/call-e2ee";
import { callEncryptionFacts, PARTICIPANT_TTL_MS } from "@/lib/chat/meetings";

export interface RoomSeat {
    /** The meeting's own name; empty for a conversation's call. */
    readonly title: string;
}

export async function roomSeat(
    userId: string,
    meetingId: string,
    now = Date.now()
): Promise<RoomSeat | null> {
    const seat = await prisma.meetingParticipant.findFirst({
        where: {
            userId,
            meetingId,
            leftAt: null,
            admission: "admitted",
            serverDeafened: false,
            lastSeenAt: { gte: new Date(now - PARTICIPANT_TTL_MS) },
            meeting: { endedAt: null }
        },
        orderBy: { joinedAt: "desc" },
        select: { meeting: { select: { channelId: true, title: true } } }
    });
    if (!seat) return null;
    const { channelId, title } = seat.meeting;
    if (channelId && !(await channelAccess({ id: userId }, channelId))) return null;
    return { title };
}

/** Whether this call's media is end-to-end encrypted: every call but a stage's. */
export async function roomEncrypted(meetingId: string): Promise<boolean> {
    return callEncrypted((await callEncryptionFacts(meetingId)).stage);
}

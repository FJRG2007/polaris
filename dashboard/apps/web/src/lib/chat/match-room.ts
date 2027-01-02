/**
 * The conversation of a game match: an ordinary private group, so it is read and
 * written with everything a chat has. The game decides who is in it (whoever is
 * seated) and when it ends; nobody adds people to it from the chat. Marked
 * `matchRoom`, so the chat lists and counts it nowhere, and deleted with its
 * match.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { publishChatChange } from "./live";
import { discardChannel } from "./chat-service";

// Far past the two hours a match is kept idle, so a match in progress keeps its room.
const STALE_MS = 24 * 60 * 60_000;
const SWEEP_BATCH = 100;

function changed(channelId: string, audience: readonly string[]): void {
    publishChatChange({
        channelId,
        kind: "channels",
        actorId: audience[0] ?? "",
        audience: [...audience]
    });
}

/** Opens the group for these accounts; the first one runs it. */
export async function openMatchRoom(name: string, userIds: readonly string[]): Promise<string> {
    const members = [...new Set(userIds)];
    const channel = await prisma.chatChannel.create({
        data: {
            kind: "group",
            matchRoom: true,
            name,
            private: true,
            lastMessageAt: new Date(),
            createdById: members[0],
            ownerId: members[0],
            membersMayInvite: false,
            membersMayEdit: false,
            members: { createMany: { data: members.map((userId) => ({ userId })) } }
        },
        select: { id: true }
    });
    changed(channel.id, members);
    return channel.id;
}

export async function addToMatchRoom(channelId: string, userId: string): Promise<void> {
    await prisma.chatChannelMember.createMany({
        data: [{ channelId, userId }],
        skipDuplicates: true
    });
    changed(channelId, [userId]);
}

export async function removeFromMatchRoom(channelId: string, userId: string): Promise<void> {
    await prisma.chatChannelMember.deleteMany({ where: { channelId, userId } });
    changed(channelId, [userId]);
}

/** The match is gone, and its conversation with it: messages, files and all. */
export async function closeMatchRoom(channelId: string): Promise<void> {
    // Read first: the memberships go with the channel.
    const members = await prisma.chatChannelMember.findMany({
        where: { channelId },
        select: { userId: true }
    });
    await discardChannel(channelId);
    changed(
        channelId,
        members.map((member) => member.userId)
    );
}

/**
 * Rooms whose match went without closing them: matches live in memory, so a
 * restart forgets them. Bounded; what is left is the next run's.
 */
export async function sweepStaleMatchRooms(now: Date = new Date()): Promise<number> {
    const stale = await prisma.chatChannel.findMany({
        where: { matchRoom: true, lastMessageAt: { lt: new Date(now.getTime() - STALE_MS) } },
        select: { id: true },
        take: SWEEP_BATCH
    });
    for (const room of stale) await closeMatchRoom(room.id);
    return stale.length;
}

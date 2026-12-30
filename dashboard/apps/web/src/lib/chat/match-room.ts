/**
 * The conversation of a game match: an ordinary private group, so it is read and
 * written with everything a chat has. The game decides who is in it (whoever is
 * seated) and when it ends; nobody adds people to it from the chat.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { publishChatChange } from "./live";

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

/** The match is gone: what was said stays readable and nothing more is posted. */
export async function closeMatchRoom(channelId: string): Promise<void> {
    await prisma.chatChannel.updateMany({ where: { id: channelId }, data: { archived: true } });
    const members = await prisma.chatChannelMember.findMany({
        where: { channelId },
        select: { userId: true }
    });
    changed(
        channelId,
        members.map((member) => member.userId)
    );
}

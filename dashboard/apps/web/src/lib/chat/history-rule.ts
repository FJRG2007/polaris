/**
 * The history-visibility rule on its own (see `history-visibility.ts`, which
 * re-exports it and holds the reads every message read asks): whether people
 * who join later read earlier history, and the earliest moment one reader may
 * read from. Kept apart from `./access` so the MLS delivery service - which
 * decides who may be handed an epoch's key - asks exactly the rule a read is
 * answered by, without loading the whole access layer (`mls-delivery.ts`
 * `epochKeyGaps`).
 */

import { prisma } from "@polaris/db";

/** What a channel stores: follow the space (or, for a group, show), or say. */
export const NEWCOMER_HISTORY = ["inherit", "on", "off"] as const;
export type NewcomerHistory = (typeof NEWCOMER_HISTORY)[number];

/** Whether people who join later read earlier history in this conversation. */
export function newcomersReadHistory(
    channel: {
        readonly kind: string;
        readonly spaceId: string | null;
        readonly newcomerHistory: string;
    },
    spaceDefault: boolean | null
): boolean {
    if (channel.kind === "dm") return true;
    if (channel.newcomerHistory === "on") return true;
    if (channel.newcomerHistory === "off") return false;
    return channel.spaceId ? (spaceDefault ?? true) : true;
}

/**
 * The earliest moment this reader may read from, or null for all of it.
 *
 * In a space's open channel, joining the space is joining the room: reading one
 * leaves a channel row behind, so the row's age would hide history from a member
 * of years the first time they opened a channel. A private channel or a group is
 * joined by being added to it. Somebody who reaches a room with no membership
 * row at all (a room handed to their team) was handed it whole.
 */
export function historyFloor(input: {
    readonly readsHistory: boolean;
    readonly spaceId: string | null;
    readonly private: boolean;
    readonly channelJoinedAt: Date | null;
    readonly spaceJoinedAt: Date | null;
}): Date | null {
    if (input.readsHistory) return null;
    if (input.spaceId && !input.private) return input.spaceJoinedAt ?? input.channelJoinedAt;
    return input.channelJoinedAt;
}

/**
 * The floor of one conversation for each of these people, as a read by each
 * would be answered (`historyFloor`, and a chat they cleared for themselves):
 * null for all of it, a date to read from, or absent for somebody nothing
 * proves was ever let in (no channel row where one is needed).
 *
 * A conversation that cannot be found is read as closed to newcomers: only
 * a membership row proves anything there.
 */
export async function historyFloorsOf(channelId: string, userIds: readonly string[]): Promise<Map<string, Date | null>> {
    const ids = [...new Set(userIds)];
    const floors = new Map<string, Date | null>();
    if (ids.length === 0) return floors;
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { kind: true, spaceId: true, private: true, newcomerHistory: true }
    });
    const openSpace = Boolean(channel?.spaceId && !channel.private);
    const [space, channelRows, spaceRows] = await Promise.all([
        channel?.spaceId ? prisma.chatSpace.findUnique({ where: { id: channel.spaceId }, select: { newcomerHistory: true } }) : Promise.resolve(null),
        prisma.chatChannelMember.findMany({ where: { channelId, userId: { in: ids } }, select: { userId: true, createdAt: true, clearedAt: true } }),
        openSpace && channel?.spaceId
            ? prisma.chatSpaceMember.findMany({ where: { spaceId: channel.spaceId, userId: { in: ids } }, select: { userId: true, createdAt: true } })
            : Promise.resolve([] as { userId: string; createdAt: Date }[])
    ]);
    const joined = new Map(channelRows.map((row) => [row.userId, row]));
    const spaceJoined = new Map(spaceRows.map((row) => [row.userId, row.createdAt]));
    const readsHistory = channel ? newcomersReadHistory(channel, space?.newcomerHistory ?? null) : false;
    for (const id of ids) {
        const row = joined.get(id);
        const spaceAt = spaceJoined.get(id) ?? null;
        // Nothing proves they were let in where a row is what lets them in: left out.
        if (!channel && !row) continue;
        const floor = historyFloor({
            readsHistory,
            spaceId: channel?.spaceId ?? null,
            private: channel?.private ?? true,
            channelJoinedAt: row?.createdAt ?? null,
            spaceJoinedAt: spaceAt
        });
        const cleared = row?.clearedAt ?? null;
        floors.set(id, cleared && (!floor || floor.getTime() < cleared.getTime()) ? cleared : floor);
    }
    return floors;
}

/** Whether somebody whose floor is `floor` (`historyFloorsOf`) may read a message sent at `at`. */
export function readsFrom(floors: ReadonlyMap<string, Date | null>, userId: string, at: Date): boolean {
    if (!floors.has(userId)) return false;
    const floor = floors.get(userId);
    return !floor || floor.getTime() <= at.getTime();
}

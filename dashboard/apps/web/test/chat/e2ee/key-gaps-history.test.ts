/**
 * Newcomers get the keys to the history they are shown (round 2, item 2).
 *
 * History visibility defaults to on, and in a space's open channel joining the
 * space is joining the room - yet an epoch's key was only passed to somebody
 * whose channel row predated the epoch's last message, and that row is made
 * lazily on a first read. So a newcomer was shown earlier history and could
 * open none of it. `epochKeyGaps` now asks the rule a read is answered by
 * (`historyFloorsOf`).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryTablesState } from "./support/mls-tables";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, seq: 0n }));

vi.mock("@polaris/db", async () => {
    const { memoryPrisma: make } = await import("./support/mls-tables");
    const base = make(state as MemoryTablesState);
    const rows = (name: string) => (state.tables[name] ??= []);
    return {
        prisma: {
            ...base,
            chatSpace: { findUnique: async ({ where }: { where: { id: string } }) => rows("chatSpace").find((row) => row.id === where.id) ?? null },
            chatSpaceMember: {
                findMany: async ({ where }: { where: { spaceId: string; userId: { in: string[] } } }) =>
                    rows("chatSpaceMember").filter((row) => row.spaceId === where.spaceId && where.userId.in.includes(row.userId as string))
            }
        }
    };
});
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => null }));

const { epochKeyGaps } = await import("@/lib/chat/e2ee/mls-delivery");
const { historyFloorsOf, readsFrom } = await import("@/lib/chat/history-rule");

const CHANNEL = "c0000000-0000-4000-8000-000000000001";
const SPACE = "50000000-0000-4000-8000-000000000001";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const CAROL = "c1000000-0000-4000-8000-000000000001";
const DAVE = "d0000000-0000-4000-8000-000000000001";
const hour = 60 * 60 * 1000;
const sentAt = new Date(Date.now() - hour);

function seed(channel: Row | null, members: Row[], spaceMembers: Row[] = [], space: Row | null = null) {
    state.tables = {
        chatHistoryKey: [{ channelId: CHANNEL, epoch: 1n, recipient: ALICE, envelope: Buffer.alloc(8, 1) }],
        chatMessage: [{ id: crypto.randomUUID(), channelId: CHANNEL, authorId: ALICE, e2eeEpoch: 1n, deletedAt: null, createdAt: sentAt }],
        chatAccountKey: [CAROL, DAVE].map((userId, at) => ({ userId, akVersion: 1, signPublicKey: Buffer.alloc(32, 9), hpkePublicKey: Buffer.alloc(32, at + 1) })),
        chatChannel: channel ? [channel] : [],
        chatChannelMember: members,
        chatSpace: space ? [space] : [],
        chatSpaceMember: spaceMembers
    };
}

const named = async () => (await epochKeyGaps(CHANNEL, ALICE, [ALICE, CAROL, DAVE])).flatMap((gap) => gap.accountKeys.map((key) => key.userId)).sort();

describe("who is handed an epoch's key follows history visibility", () => {
    beforeEach(() => {
        state.tables = {};
    });

    it("hands it to a newcomer of a group that shows newcomers its history (the default)", async () => {
        seed({ id: CHANNEL, kind: "group", spaceId: null, private: true, newcomerHistory: "inherit" }, [
            { channelId: CHANNEL, userId: CAROL, createdAt: new Date(sentAt.getTime() - hour), clearedAt: null },
            // Dave was let in after the message: shown it anyway, so given its key.
            { channelId: CHANNEL, userId: DAVE, createdAt: new Date(), clearedAt: null }
        ]);
        expect(await named()).toEqual([CAROL, DAVE]);
    });

    it("keeps it from a newcomer where history is hidden from newcomers", async () => {
        seed({ id: CHANNEL, kind: "group", spaceId: null, private: true, newcomerHistory: "off" }, [
            { channelId: CHANNEL, userId: CAROL, createdAt: new Date(sentAt.getTime() - hour), clearedAt: null },
            { channelId: CHANNEL, userId: DAVE, createdAt: new Date(), clearedAt: null }
        ]);
        expect(await named()).toEqual([CAROL]);
    });

    it("counts an open space channel from the space join, not the channel row made on a first read", async () => {
        seed(
            { id: CHANNEL, kind: "text", spaceId: SPACE, private: false, newcomerHistory: "inherit" },
            // Both rows made just now, by opening the channel.
            [
                { channelId: CHANNEL, userId: CAROL, createdAt: new Date(), clearedAt: null },
                { channelId: CHANNEL, userId: DAVE, createdAt: new Date(), clearedAt: null }
            ],
            // Carol was in the space long before the message, Dave joined it after.
            [
                { spaceId: SPACE, userId: CAROL, createdAt: new Date(sentAt.getTime() - 24 * hour) },
                { spaceId: SPACE, userId: DAVE, createdAt: new Date() }
            ],
            // The space hides history from newcomers.
            { id: SPACE, newcomerHistory: false }
        );
        expect(await named()).toEqual([CAROL]);
    });

    it("hands it to an open space channel's member with no channel row yet, where history is shown", async () => {
        seed({ id: CHANNEL, kind: "text", spaceId: SPACE, private: false, newcomerHistory: "on" }, [], [{ spaceId: SPACE, userId: DAVE, createdAt: new Date() }]);
        expect(await named()).toEqual([CAROL, DAVE]);
    });

    it("keeps it from somebody who cleared the chat after the message", async () => {
        seed({ id: CHANNEL, kind: "group", spaceId: null, private: true, newcomerHistory: "on" }, [
            { channelId: CHANNEL, userId: CAROL, createdAt: new Date(sentAt.getTime() - hour), clearedAt: new Date() },
            { channelId: CHANNEL, userId: DAVE, createdAt: new Date(sentAt.getTime() - hour), clearedAt: null }
        ]);
        expect(await named()).toEqual([DAVE]);
    });

    it("reads a conversation it cannot find as closed: only a row from before proves anything", async () => {
        seed(null, [
            { channelId: CHANNEL, userId: CAROL, createdAt: new Date(sentAt.getTime() - hour), clearedAt: null },
            { channelId: CHANNEL, userId: DAVE, createdAt: new Date(), clearedAt: null }
        ]);
        expect(await named()).toEqual([CAROL]);
        const floors = await historyFloorsOf(CHANNEL, [CAROL, DAVE, "e0000000-0000-4000-8000-000000000001"]);
        expect(readsFrom(floors, "e0000000-0000-4000-8000-000000000001", sentAt)).toBe(false);
    });
});

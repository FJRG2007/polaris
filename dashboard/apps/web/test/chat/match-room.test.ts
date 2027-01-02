/** The group a game match is talked in: seats only, listed nowhere, gone with the match. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    create: vi.fn(async (_args: unknown) => ({ id: "room-1" })),
    findRooms: vi.fn(async (_args: unknown) => [{ id: "old-room" }]),
    discard: vi.fn(async (_id: string) => undefined),
    createMany: vi.fn(async () => ({ count: 1 })),
    deleteMany: vi.fn(async () => ({ count: 1 })),
    findMany: vi.fn(async () => [{ userId: "owner" }, { userId: "ana" }]),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        chatChannel: { create: db.create, findMany: db.findRooms },
        chatChannelMember: {
            createMany: db.createMany,
            deleteMany: db.deleteMany,
            findMany: db.findMany
        }
    }
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: db.publish }));
vi.mock("@/lib/chat/chat-service", () => ({ discardChannel: db.discard }));

import * as room from "@/lib/chat/match-room";
import { onShelf } from "@/app/(app)/chat/lock-shelf";

beforeEach(() => vi.clearAllMocks());

describe("a match room", () => {
    it("is a private group of the seats that nobody adds to", async () => {
        await expect(room.openMatchRoom("Arcade ABC123", ["owner", "ana", "owner"])).resolves.toBe(
            "room-1"
        );
        expect(db.create.mock.calls[0]![0]).toMatchObject({
            data: {
                kind: "group",
                matchRoom: true,
                private: true,
                membersMayInvite: false,
                members: { createMany: { data: [{ userId: "owner" }, { userId: "ana" }] } }
            }
        });
    });

    it("is deleted when the match ends, and tells the members it had", async () => {
        await room.closeMatchRoom("room-1");
        expect(db.discard).toHaveBeenCalledWith("room-1");
        expect(db.findMany.mock.invocationCallOrder[0]!).toBeLessThan(
            db.discard.mock.invocationCallOrder[0]!
        );
        expect(db.publish).toHaveBeenCalledWith(
            expect.objectContaining({ audience: ["owner", "ana"] })
        );
    });

    it("is on no shelf of the conversation list", () => {
        const flags = { locked: false, hidden: false };
        expect(onShelf({ ...flags, matchRoom: true }, "all", false)).toBe(false);
        expect(onShelf(flags, "all", false)).toBe(true);
    });

    it("is swept only when it is a match room with nothing said for a day", async () => {
        const now = new Date("2026-06-02T12:00:00.000Z");
        await expect(room.sweepStaleMatchRooms(now)).resolves.toBe(1);
        // Ordinary groups and rooms of matches still talking are outside the query.
        expect(db.findRooms.mock.calls[0]![0]).toMatchObject({
            where: {
                matchRoom: true,
                lastMessageAt: { lt: new Date("2026-06-01T12:00:00.000Z") }
            }
        });
        expect(db.discard).toHaveBeenCalledWith("old-room");
    });
});

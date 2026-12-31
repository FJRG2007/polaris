/** The group a game match is talked in: seats only, and read-only once it ends. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    create: vi.fn(async (_args: unknown) => ({ id: "room-1" })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    createMany: vi.fn(async () => ({ count: 1 })),
    deleteMany: vi.fn(async () => ({ count: 1 })),
    findMany: vi.fn(async () => [{ userId: "owner" }, { userId: "ana" }]),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        chatChannel: { create: db.create, updateMany: db.updateMany },
        chatChannelMember: {
            createMany: db.createMany,
            deleteMany: db.deleteMany,
            findMany: db.findMany
        }
    }
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: db.publish }));

import * as room from "@/lib/chat/match-room";

beforeEach(() => vi.clearAllMocks());

describe("a match room", () => {
    it("is a private group of the seats that nobody adds to", async () => {
        await expect(room.openMatchRoom("Arcade ABC123", ["owner", "ana", "owner"])).resolves.toBe(
            "room-1"
        );
        expect(db.create.mock.calls[0]![0]).toMatchObject({
            data: {
                kind: "group",
                private: true,
                membersMayInvite: false,
                members: { createMany: { data: [{ userId: "owner" }, { userId: "ana" }] } }
            }
        });
    });

    it("is archived when the match ends, and tells its members", async () => {
        await room.closeMatchRoom("room-1");
        expect(db.updateMany).toHaveBeenCalledWith({
            where: { id: "room-1" },
            data: { archived: true }
        });
        expect(db.publish).toHaveBeenCalledWith(
            expect.objectContaining({ audience: ["owner", "ana"] })
        );
    });
});

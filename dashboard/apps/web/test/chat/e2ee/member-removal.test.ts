/**
 * Decision 3: when a group's owner removes somebody from a sealed group, the
 * owner's device rotates the group's keys; a refused removal, or a conversation
 * that is not sealed, rotates nothing.
 */

import { describe, expect, it, vi } from "vitest";
import { rotateAfterRemoval, thenRotate, type RemovalDevice } from "@/lib/chat/e2ee/member-removal";

const CHANNEL = "0190f0a0-0000-7000-8000-0000000000c3";
const BOB = "0190f0a0-0000-7000-8000-0000000000b2";

function device(
    over: Partial<RemovalDevice> = {}
): RemovalDevice & { removed: [string, readonly string[]][] } {
    const removed: [string, readonly string[]][] = [];
    return {
        removed,
        sealed: async () => true,
        removeAccounts: async (channelId, userIds) => {
            removed.push([channelId, userIds]);
            return userIds.map((id) => `${id}/phone-01`);
        },
        ...over
    };
}

describe("rotating a sealed group after a removal", () => {
    it("removes the person's leaves from the owner's device", async () => {
        const mine = device();
        expect(await rotateAfterRemoval(CHANNEL, [BOB], mine)).toBe("rotated");
        expect(mine.removed).toEqual([[CHANNEL, [BOB]]]);
    });

    it("does nothing for a conversation that is not sealed", async () => {
        const mine = device({ sealed: async () => false });
        expect(await rotateAfterRemoval(CHANNEL, [BOB], mine)).toBe("skipped");
        expect(mine.removed).toEqual([]);
    });

    it("leaves it to the next send when this device holds no group, or cannot reach the server", async () => {
        expect(
            await rotateAfterRemoval(CHANNEL, [BOB], device({ removeAccounts: async () => [] }))
        ).toBe("later");
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(
            await rotateAfterRemoval(
                CHANNEL,
                [BOB],
                device({ removeAccounts: async () => Promise.reject(new Error("offline")) })
            )
        ).toBe("later");
    });

    it("refuses what is not a conversation and people, without touching the device", async () => {
        const mine = device();
        expect(await rotateAfterRemoval("not-a-uuid", [BOB], mine)).toBe("skipped");
        expect(await rotateAfterRemoval(CHANNEL, [], mine)).toBe("skipped");
        expect(await rotateAfterRemoval(CHANNEL, ["nobody"], mine)).toBe("skipped");
        expect(mine.removed).toEqual([]);
    });
});

describe("a removal followed by its rotation", () => {
    it("hands the answer back and rotates once the server accepted it", async () => {
        const mine = device();
        const result = await thenRotate(Promise.resolve({}), CHANNEL, [BOB], mine);
        expect(result).toEqual({});
        await vi.waitFor(() => expect(mine.removed).toEqual([[CHANNEL, [BOB]]]));
    });

    it("rotates nothing when the server refused", async () => {
        const mine = device();
        expect(await thenRotate(Promise.resolve({ error: "No" }), CHANNEL, [BOB], mine)).toEqual({
            error: "No"
        });
        expect(await thenRotate(Promise.resolve(null), CHANNEL, [BOB], mine)).toBeNull();
        expect(mine.removed).toEqual([]);
    });
});

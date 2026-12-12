/**
 * A friend request by username goes through the lookup guard, as one exact
 * lookup scoped to "friend" and charged to the requester.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const STOP = new Error("guard refused");
const guardedLookup = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw STOP;
});
const userFind = vi.fn();

vi.mock("@/lib/people/lookup-guard", () => ({
    guardedLookup,
    guardedBatch: vi.fn(),
    LookupThrottled: class LookupThrottled extends Error {},
    throttledMinutes: () => 1
}));
vi.mock("@polaris/db", () => ({ prisma: { user: { findFirst: userFind, findUnique: userFind } } }));

const { requestFriendByUsername } = await import("@/lib/friends-service");

beforeEach(() => vi.clearAllMocks());

describe("requestFriendByUsername", () => {
    it("looks the handle up through the guard, without the @ and lowercased", async () => {
        await expect(
            requestFriendByUsername("requester-fixture", " @Fixture_Handle ")
        ).rejects.toBe(STOP);
        expect(guardedLookup).toHaveBeenCalledTimes(1);
        expect(guardedLookup.mock.calls[0]?.[0]).toEqual(
            expect.objectContaining({ id: "requester-fixture" })
        );
        expect(guardedLookup.mock.calls[0]?.[1]).toEqual(
            expect.objectContaining({ scope: "friend", term: "fixture_handle" })
        );
        expect(userFind).not.toHaveBeenCalled();
    });
});

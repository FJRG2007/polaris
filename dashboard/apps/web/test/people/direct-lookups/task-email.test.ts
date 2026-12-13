/**
 * Sending a task to a list of addresses goes through the lookup guard as one
 * batch scoped to "share": every address is its own term, so a list of guesses
 * is charged as that many guesses.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const STOP = new Error("guard refused");
const guardedBatch = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw STOP;
});
const userFindMany = vi.fn();

vi.mock("@/lib/people/lookup-guard", () => ({
    guardedBatch,
    guardedLookup: vi.fn(),
    LookupThrottled: class LookupThrottled extends Error {},
    throttledMinutes: () => 1
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        task: {
            findUnique: vi.fn(async () => ({
                name: "Fixture task",
                number: 1,
                space: { prefix: "FIX" }
            }))
        },
        user: { findMany: userFindMany }
    }
}));

const { sendTaskByEmail } = await import("@/lib/tasks/share-service");

beforeEach(() => vi.clearAllMocks());

describe("sendTaskByEmail", () => {
    it("charges every address to the sender through the guard", async () => {
        const sender = { id: "sender-fixture", name: "Fixture Sender" };
        await expect(
            sendTaskByEmail(sender, {
                taskId: "018f2b7a-0000-7000-8000-0000000000c1",
                emails: ["One@Example.TEST", "two@example.test"]
            } as never)
        ).rejects.toBe(STOP);
        expect(guardedBatch).toHaveBeenCalledTimes(1);
        expect(guardedBatch.mock.calls[0]?.[0]).toEqual(sender);
        expect(guardedBatch.mock.calls[0]?.[1]).toEqual(
            expect.objectContaining({
                scope: "share",
                terms: ["one@example.test", "two@example.test"]
            })
        );
        expect(userFindMany).not.toHaveBeenCalled();
    });
});

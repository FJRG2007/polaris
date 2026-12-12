/**
 * Putting somebody on a team by email or username goes through the lookup
 * guard, as one exact lookup scoped to "team" and charged to whoever is adding
 * them - and a refused lookup reads nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const STOP = new Error("guard refused");
const guardedLookup = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw STOP;
});
const userFindFirst = vi.fn();

vi.mock("@/lib/people/lookup-guard", () => ({
    guardedLookup,
    guardedBatch: vi.fn(),
    LookupThrottled: class LookupThrottled extends Error {},
    throttledMinutes: () => 1
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        team: { findUnique: vi.fn(async () => ({ orgId: "org-fixture" })) },
        user: { findFirst: userFindFirst }
    }
}));

const { addTeamMember } = await import("@/lib/orgs/org-service");

beforeEach(() => vi.clearAllMocks());

describe("addTeamMember", () => {
    it("looks the identifier up through the guard, exact, as the caller", async () => {
        const caller = { id: "caller-fixture", isAdmin: false };
        await expect(
            addTeamMember("team-fixture", "  Fixture@Example.TEST ", "member", caller)
        ).rejects.toBe(STOP);
        expect(guardedLookup).toHaveBeenCalledTimes(1);
        expect(guardedLookup.mock.calls[0]?.[0]).toEqual(caller);
        expect(guardedLookup.mock.calls[0]?.[1]).toEqual({
            scope: "team",
            term: "fixture@example.test",
            exact: true
        });
        expect(userFindFirst).not.toHaveBeenCalled();
    });
});

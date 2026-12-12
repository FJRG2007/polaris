/**
 * Inviting somebody to a shared vault by email goes through the lookup guard,
 * as one exact lookup scoped to "vault" and charged to the inviter.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const STOP = new Error("guard refused");
const guardedLookup = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw STOP;
});
const userFindUnique = vi.fn();

vi.mock("@/lib/people/lookup-guard", () => ({
    guardedLookup,
    guardedBatch: vi.fn(),
    LookupThrottled: class LookupThrottled extends Error {},
    throttledMinutes: () => 1
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: { user: { findUnique: userFindUnique } } }));

const { inviteMember } = await import("@/lib/vault/orgs");

beforeEach(() => vi.clearAllMocks());

describe("vault inviteMember", () => {
    it("looks the address up through the guard, exact, as the inviter", async () => {
        await expect(
            inviteMember("vault-fixture", " Member@Example.TEST ", 2, { id: "inviter-fixture" })
        ).rejects.toBe(STOP);
        expect(guardedLookup).toHaveBeenCalledTimes(1);
        expect(guardedLookup.mock.calls[0]?.[0]).toEqual({ id: "inviter-fixture" });
        expect(guardedLookup.mock.calls[0]?.[1]).toEqual({
            scope: "vault",
            term: "member@example.test",
            exact: true
        });
        expect(userFindUnique).not.toHaveBeenCalled();
    });
});

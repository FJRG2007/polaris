/**
 * Inviting a game server player by email goes through the lookup guard, as one
 * exact lookup scoped to "games" and charged to whoever manages the server.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const STOP = new Error("guard refused");
const guardedLookup = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw STOP;
});
const userFindFirst = vi.fn();
const manager = { id: "manager-fixture", isAdmin: false };

vi.mock("@/lib/people/lookup-guard", () => ({
    guardedLookup,
    guardedBatch: vi.fn(),
    LookupThrottled: class LookupThrottled extends Error {},
    throttledMinutes: () => 1
}));
vi.mock("@/lib/invite-service", () => ({ createInvite: vi.fn() }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: { user: { findFirst: userFindFirst } } }));
vi.mock("@/lib/apps/install-access", () => ({
    requireGameServer: vi.fn(async () => ({ user: manager, access: {} })),
    gamePermissionsFor: vi.fn(),
    installRef: vi.fn(),
    sharingRightsFor: vi.fn()
}));

const { invitePlayer } = await import("@/lib/apps/install-sharing");

beforeEach(() => vi.clearAllMocks());

describe("invitePlayer", () => {
    it("looks the address up through the guard, exact, as the manager", async () => {
        await expect(
            invitePlayer({
                installedAppId: "install-fixture",
                email: " Player@Example.TEST ",
                player: "fixture_player",
                followSignIns: false
            })
        ).rejects.toBe(STOP);
        expect(guardedLookup).toHaveBeenCalledTimes(1);
        expect(guardedLookup.mock.calls[0]?.[0]).toEqual(manager);
        expect(guardedLookup.mock.calls[0]?.[1]).toEqual({
            scope: "games",
            term: "player@example.test",
            exact: true
        });
        expect(userFindFirst).not.toHaveBeenCalled();
    });

    it("refuses a malformed address before any lookup, through the shared email schema", async () => {
        const answer = await invitePlayer({
            installedAppId: "install-fixture",
            email: "player@",
            player: "fixture_player",
            followSignIns: false
        });
        expect(answer).toHaveProperty("error");
        expect(guardedLookup).not.toHaveBeenCalled();
    });
});

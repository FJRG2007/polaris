/**
 * Granting VPN access by email goes through the lookup guard, as one exact
 * lookup scoped to "vpn", charged to the administrator (counted, never blocked).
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
vi.mock("@/lib/session", () => ({
    requireAdmin: vi.fn(async () => ({ id: "admin-fixture", isAdmin: true })),
    requireUser: vi.fn()
}));

const { grantVpnAccessAction } = await import("@/app/(app)/vpn/connect-actions");

beforeEach(() => vi.clearAllMocks());

describe("grantVpnAccessAction", () => {
    it("looks the address up through the guard as an administrator", async () => {
        await expect(
            grantVpnAccessAction({
                email: " Member@Example.TEST ",
                nodes: [],
                deviceLimit: 3,
                dataLimitGb: null,
                expiresAt: null,
                suspended: false
            })
        ).rejects.toBe(STOP);
        expect(guardedLookup).toHaveBeenCalledTimes(1);
        expect(guardedLookup.mock.calls[0]?.[0]).toEqual({ id: "admin-fixture", isAdmin: true });
        expect(guardedLookup.mock.calls[0]?.[1]).toEqual({
            scope: "vpn",
            term: "member@example.test",
            exact: true
        });
        expect(userFindUnique).not.toHaveBeenCalled();
    });
});

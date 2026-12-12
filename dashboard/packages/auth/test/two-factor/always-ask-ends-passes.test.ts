/**
 * Turning "always ask for the second step" on ends the passes the account
 * already holds, so its list of remembered devices never shows one the setting
 * would refuse. Turning it off leaves the list alone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    upsert: vi.fn(async (_args: unknown) => ({})),
    verificationDelete: vi.fn(async (_args: unknown) => ({ count: 2 })),
    trustedDelete: vi.fn(async (_args: unknown) => ({ count: 2 }))
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userSecurity: { upsert: db.upsert },
        verification: { deleteMany: db.verificationDelete },
        trustedDevice: { deleteMany: db.trustedDelete }
    }
}));

const { setAccountAlwaysAsk } = await import("../../src/security-profile.js");

beforeEach(() => {
    db.upsert.mockClear();
    db.verificationDelete.mockClear();
    db.trustedDelete.mockClear();
});

describe("setAccountAlwaysAsk", () => {
    it("ends the account's remembered-device passes when turned on", async () => {
        await setAccountAlwaysAsk("user-1", true);
        expect(db.upsert).toHaveBeenCalledTimes(1);
        expect(db.verificationDelete).toHaveBeenCalledWith({
            where: { identifier: { startsWith: "trust-device-" }, value: "user-1" }
        });
        expect(db.trustedDelete).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    });

    it("leaves them alone when turned off", async () => {
        await setAccountAlwaysAsk("user-1", false);
        expect(db.upsert).toHaveBeenCalledTimes(1);
        expect(db.verificationDelete).not.toHaveBeenCalled();
        expect(db.trustedDelete).not.toHaveBeenCalled();
    });
});

/** A QR sign-in code takes one answer: the first (VULN-0074). */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Code {
    userCode: string;
    userId: string | null;
    status: string;
    expiresAt: Date;
}

const world = vi.hoisted(() => ({ code: null as Code | null }));

vi.mock("@polaris/db", () => ({
    prisma: {
        deviceCode: {
            updateMany: async ({
                where,
                data
            }: {
                where: { userCode: string; userId: string; status: string };
                data: { status: string };
            }) => {
                const row = world.code;
                const held =
                    row &&
                    row.userCode === where.userCode &&
                    row.userId === where.userId &&
                    row.status === where.status &&
                    row.expiresAt.getTime() > Date.now();
                if (held) row.status = data.status;
                return { count: held ? 1 : 0 };
            }
        }
    }
}));

const { decideDeviceCode } = await import("../../src/device-login.js");

const as = (userId: string | null) =>
    ({
        api: { getSession: async () => (userId ? { user: { id: userId } } : null) }
    }) as unknown as Parameters<typeof decideDeviceCode>[0];

const decide = (approve: boolean, userId: string | null = "owner") =>
    decideDeviceCode(as(userId), "ABCD2345", approve, new Headers());

beforeEach(() => {
    world.code = {
        userCode: "ABCD2345",
        userId: "owner",
        status: "pending",
        expiresAt: new Date(Date.now() + 60_000)
    };
});

describe("answering a QR sign-in", () => {
    it("records an approval and a denial", async () => {
        expect(await decide(true)).toEqual({});
        expect(world.code!.status).toBe("approved");
        world.code!.status = "pending";
        expect(await decide(false)).toEqual({});
        expect(world.code!.status).toBe("denied");
    });

    it("keeps the first of two simultaneous answers", async () => {
        const [deny, approve] = await Promise.all([decide(false), decide(true)]);
        expect(deny).toEqual({});
        expect(approve.error).toBeTruthy();
        expect(world.code!.status).toBe("denied");
    });

    it("refuses another account, no session and an expired code", async () => {
        expect((await decide(true, "someone-else")).error).toBeTruthy();
        expect((await decide(true, null)).error).toBeTruthy();
        world.code!.expiresAt = new Date(Date.now() - 1000);
        expect((await decide(true)).error).toBeTruthy();
        expect(world.code!.status).toBe("pending");
    });
});

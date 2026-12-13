/**
 * Device records go after months unseen, and a flag outlives that only while it
 * still holds.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_FORGET_MS, FLAG_MS } from "@polaris/core";

interface Device {
    id: string;
    lastSeenAt: Date;
    flaggedAt: Date | null;
}
const devices: Device[] = [];

type Where = {
    id?: { in: string[] };
    lastSeenAt: { lt: Date };
    OR: ({ flaggedAt: null } | { flaggedAt: { lt: Date } })[];
};
const matches = (device: Device, where: Where) =>
    (!where.id || where.id.in.includes(device.id)) &&
    device.lastSeenAt < where.lastSeenAt.lt &&
    where.OR.some((rule) =>
        rule.flaggedAt === null
            ? device.flaggedAt === null
            : device.flaggedAt !== null && device.flaggedAt < rule.flaggedAt.lt
    );

vi.mock("@polaris/db", () => ({
    prisma: {
        riskDevice: {
            findMany: async ({ where, take }: { where: Where; take: number }) =>
                devices
                    .filter((device) => matches(device, where))
                    .slice(0, take)
                    .map(({ id }) => ({ id })),
            deleteMany: async ({ where }: { where: Where }) => {
                const gone = devices.filter((device) => matches(device, where));
                for (const device of gone) devices.splice(devices.indexOf(device), 1);
                return { count: gone.length };
            }
        }
    }
}));

const { pruneRiskDevices } = await import("../../../src/lib/session-risk/prune");

const now = new Date("2026-06-01T00:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const DAY = 24 * 60 * 60_000;

beforeEach(() => {
    devices.length = 0;
});

describe("pruneRiskDevices", () => {
    it("forgets a device unseen past the window and keeps a recent one", async () => {
        devices.push(
            { id: "old", lastSeenAt: ago(DEVICE_FORGET_MS + DAY), flaggedAt: null },
            { id: "recent", lastSeenAt: ago(DAY), flaggedAt: null }
        );
        expect(await pruneRiskDevices(now)).toEqual({ removed: 1, more: false });
        expect(devices.map((device) => device.id)).toEqual(["recent"]);
    });

    it("keeps an old device while its flag still holds, and forgets it once it lapsed", async () => {
        devices.push(
            { id: "flagged", lastSeenAt: ago(DEVICE_FORGET_MS + DAY), flaggedAt: ago(DAY) },
            {
                id: "lapsed",
                lastSeenAt: ago(DEVICE_FORGET_MS + DAY),
                flaggedAt: ago(FLAG_MS + DAY)
            }
        );
        await pruneRiskDevices(now);
        expect(devices.map((device) => device.id)).toEqual(["flagged"]);
    });

    it("removes one batch a pass and says more are due", async () => {
        for (let index = 0; index < 501; index++)
            devices.push({
                id: `d${index}`,
                lastSeenAt: ago(DEVICE_FORGET_MS + DAY),
                flaggedAt: null
            });
        expect(await pruneRiskDevices(now)).toEqual({ removed: 500, more: true });
        expect(await pruneRiskDevices(now)).toEqual({ removed: 1, more: false });
    });
});

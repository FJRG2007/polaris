/**
 * Unattended access (`apps/remote-desktops/src/lib/unattended`): who may
 * connect, when, with what proof; and the allowed hours. The database is a small stand-in.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { supportScheduleLeftMs } from "../../../../packages/core/src/support-protocol";

const OWNER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51";
const FRIEND = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a50";
const STRANGER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a52";
const DEVICE = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const NOW = new Date("2026-03-04T12:00:00Z"); // a Wednesday

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
    device: null as Row | null,
    busy: 0,
    proof: false,
    created: [] as Row[],
    ended: [] as Row[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        supportDevice: { findUnique: vi.fn(async () => state.device) },
        supportSession: {
            updateMany: vi.fn(async (args: Row) => {
                state.ended.push(args);
                return { count: 0 };
            }),
            count: vi.fn(async () => state.busy),
            create: vi.fn(async ({ data }: { data: Row }) => {
                state.created.push(data);
                return { id: "session-1" };
            })
        }
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        settingStore: { getSetting: vi.fn(async () => null) },
        session: { sessionCan: vi.fn(async () => true) },
        auditService: { recordAudit: vi.fn(async () => undefined) },
        stepUpGrant: {
            spendStepUp: vi.fn(async () => {
                const had = state.proof;
                state.proof = false;
                return had;
            })
        },
        remoteDesktopsHost: {
            hashSupportRendezvous: vi.fn(async (value: string) => `hash:${value}`),
            mintSupportTicket: vi.fn(async () => ({ token: "t", path: "/api/deploy/ws/support" }))
        }
    }
}));
vi.mock("../../../remote-desktops/src/lib/access", () => ({ currentShelf: vi.fn() }));

import * as unattended from "../../../remote-desktops/src/lib/unattended";

const user = (id: string) => ({ id, sessionId: "s" }) as never;

beforeEach(() => {
    state.busy = 0;
    state.proof = true;
    state.created = [];
    state.ended = [];
    state.device = {
        id: DEVICE,
        userId: OWNER,
        orgId: null,
        name: "Office",
        enabled: true,
        revokedAt: null,
        allowedUserIds: [FRIEND],
        lastSeenAt: new Date(NOW.getTime() - 5_000),
        locked: false,
        days: 127,
        fromMinute: 0,
        toMinute: 1440,
        timeZone: "UTC",
        maxSessionMinutes: 60
    };
});

describe("connecting to a computer", () => {
    it("starts a session capped by the policy, spending the proof", async () => {
        const answer = await unattended.connectDevice(user(FRIEND), DEVICE, NOW);
        expect(answer.sessionId).toBe("session-1");
        expect(state.created[0]).toMatchObject({
            kind: "unattended",
            helperId: FRIEND,
            hostUserId: OWNER,
            deviceId: DEVICE,
            endsAt: new Date(NOW.getTime() + 60 * 60_000)
        });
        expect(state.proof).toBe(false);
    });

    it("asks for the proof again for the next connection", async () => {
        await unattended.connectDevice(user(OWNER), DEVICE, NOW);
        await expect(unattended.connectDevice(user(OWNER), DEVICE, NOW)).rejects.toBeInstanceOf(
            unattended.StepUpNeeded
        );
        expect(state.created).toHaveLength(1);
    });

    it.each([
        ["somebody not named", {}, STRANGER, "unattended.errors.gone"],
        ["a computer turned off", { revokedAt: NOW }, OWNER, "unattended.errors.gone"],
        ["an offline computer", { lastSeenAt: new Date(0) }, OWNER, "unattended.errors.offline"],
        ["a locked screen", { locked: true }, OWNER, "unattended.errors.locked"],
        ["a day not allowed", { days: 1 }, OWNER, "unattended.errors.hours"]
    ])("refuses %s without spending the proof", async (_name, change, who, key) => {
        Object.assign(state.device!, change);
        await expect(unattended.connectDevice(user(who), DEVICE, NOW)).rejects.toMatchObject({
            key
        });
        expect(state.proof).toBe(true);
        expect(state.created).toHaveLength(0);
    });

    it("refuses a second connection while one is open", async () => {
        state.busy = 1;
        await expect(unattended.connectDevice(user(OWNER), DEVICE, NOW)).rejects.toMatchObject({
            key: "unattended.errors.busy"
        });
    });
});

describe("allowed hours", () => {
    const office = { days: 0b0111110, fromMinute: 9 * 60, toMinute: 17 * 60, timeZone: "UTC" };

    it("counts what is left of today's window", () => {
        expect(supportScheduleLeftMs(office, NOW)).toBe(5 * 60 * 60_000);
        expect(supportScheduleLeftMs(office, new Date("2026-03-04T17:00:00Z"))).toBeNull();
        expect(supportScheduleLeftMs(office, new Date("2026-03-07T12:00:00Z"))).toBeNull();
    });

    it("keeps a window over midnight on the day it opened", () => {
        const night = { days: 1 << 3, fromMinute: 22 * 60, toMinute: 6 * 60, timeZone: "UTC" };
        expect(supportScheduleLeftMs(night, new Date("2026-03-05T01:00:00Z"))).toBe(
            5 * 60 * 60_000
        );
        expect(supportScheduleLeftMs(night, new Date("2026-03-04T01:00:00Z"))).toBeNull();
    });

    it("reads the hours in the policy's own zone, and allows nothing in an unknown one", () => {
        expect(supportScheduleLeftMs({ ...office, timeZone: "Europe/Madrid" }, NOW)).toBe(
            4 * 60 * 60_000
        );
        expect(supportScheduleLeftMs({ ...office, timeZone: "Nowhere/None" }, NOW)).toBeNull();
    });
});

/**
 * A computer pairing itself: the code the page opens carries the app's key,
 * the same computer pairing again keeps its row with a new credential, a
 * computer turned off is refused until turned back on, and a code without a
 * key (the manual flow of an older page) still pairs a new computer.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Auth {
    id: string;
    userCode: string;
    kind: string;
    status: string;
    userId: string | null;
    deviceId: string | null;
    expiresAt: Date;
}
interface Runner {
    id: string;
    userId: string;
    name: string;
    tokenHash: string;
    tokenHint: string;
    deviceKey: string | null;
    disabledAt: Date | null;
}

const db = { auths: [] as Auth[], runners: [] as Runner[], seq: 0 };
const closed: string[] = [];
const uuid = () => `00000000-0000-4000-8000-${String(++db.seq).padStart(12, "0")}`;
const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => row[key] === value);

vi.mock("@polaris/db", () => ({
    prisma: {
        cliAuthorization: {
            deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
                const before = db.auths.length;
                db.auths = db.auths.filter(
                    (row) => !(where.expiresAt ? false : matches(row as never, where))
                );
                return { count: before - db.auths.length };
            },
            create: async ({ data }: { data: Omit<Auth, "id"> }) => {
                const row = { ...data, id: uuid() } as Auth;
                db.auths.push(row);
                return row;
            },
            findUnique: async ({ where }: { where: { userCode: string } }) =>
                db.auths.find((row) => row.userCode === where.userCode) ?? null
        },
        user: {
            findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id, bannedAt: null, disabledAt: null })
        },
        agentRunner: {
            count: async ({ where }: { where: { userId: string } }) => db.runners.filter((row) => row.userId === where.userId).length,
            findFirst: async ({ where }: { where: Record<string, unknown> }) =>
                db.runners.find((row) => matches(row as never, where)) ?? null,
            findUnique: async ({ where }: { where: { tokenHash: string } }) => {
                const row = db.runners.find((one) => one.tokenHash === where.tokenHash);
                return row ? { ...row, user: { bannedAt: null, disabledAt: null } } : null;
            },
            create: async ({ data }: { data: Omit<Runner, "id" | "disabledAt"> }) => {
                const row = { disabledAt: null, ...data, id: uuid() } as Runner;
                db.runners.push(row);
                return { id: row.id };
            },
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Runner> }) => {
                const hit = db.runners.filter((row) => matches(row as never, where));
                for (const row of hit) Object.assign(row, data);
                return { count: hit.length };
            }
        }
    }
}));
vi.mock("@/lib/computers/computer-commands", () => ({
    relayNode: () => "node-a",
    sendToRunner: async (id: string) => {
        closed.push(id);
        return true;
    }
}));

const service = await import("@/lib/computers/computer-service");

const USER = "00000000-0000-4000-8000-00000000aaaa";
const KEY = "k3y_for-this-computer-123";

async function pairWith(deviceKey?: string) {
    const opened = await service.openPairing(USER, { deviceKey });
    if (!opened) throw new Error("no code");
    return service.claimPairing({ code: opened.code, name: "Work laptop" });
}

beforeEach(() => {
    db.auths = [];
    db.runners = [];
    closed.length = 0;
});

describe("computer pairing", () => {
    it("pairs a computer by itself and keeps its key", async () => {
        const claimed = await pairWith(KEY);
        expect(claimed?.userId).toBe(USER);
        expect(db.runners).toHaveLength(1);
        expect(db.runners[0]?.deviceKey).toBe(KEY);
        expect(await service.authenticateRunner(claimed!.token)).toEqual({ runnerId: claimed!.runnerId, userId: USER });
    });

    it("refreshes the same computer's credential instead of adding one", async () => {
        const first = await pairWith(KEY);
        const second = await pairWith(KEY);
        expect(second?.runnerId).toBe(first?.runnerId);
        expect(second?.token).not.toBe(first?.token);
        expect(db.runners).toHaveLength(1);
        expect(await service.authenticateRunner(first!.token)).toBeNull();
        expect(closed).toContain(first!.runnerId);
    });

    it("spends a code once", async () => {
        const opened = await service.openPairing(USER, { deviceKey: KEY });
        expect(await service.claimPairing({ code: opened!.code, name: "A" })).not.toBeNull();
        expect(await service.claimPairing({ code: opened!.code, name: "A" })).toBeNull();
    });

    it("refuses a computer its owner turned off, until it is turned back on", async () => {
        const first = await pairWith(KEY);
        expect(await service.setComputerOff(USER, first!.runnerId, true)).toBe(true);
        expect(closed).toContain(first!.runnerId);
        expect(await service.authenticateRunner(first!.token)).toBeNull();
        expect(await service.mayAutoPair(USER, KEY)).toBe(false);
        expect(await pairWith(KEY)).toBeNull();
        expect(await service.setComputerOff(USER, first!.runnerId, false)).toBe(true);
        expect(await service.mayAutoPair(USER, KEY)).toBe(true);
        expect((await pairWith(KEY))?.runnerId).toBe(first!.runnerId);
    });

    it("turns off only the caller's own computers", async () => {
        const first = await pairWith(KEY);
        expect(await service.setComputerOff("00000000-0000-4000-8000-00000000bbbb", first!.runnerId, true)).toBe(false);
        expect(db.runners[0]?.disabledAt).toBeNull();
    });

    it("still pairs from a code without a key, as an older page opened it", async () => {
        const a = await pairWith();
        const b = await pairWith();
        expect(a && b).toBeTruthy();
        expect(db.runners.map((row) => row.deviceKey)).toEqual([null, null]);
        expect(a!.runnerId).not.toBe(b!.runnerId);
    });

    it("notes the key of a computer paired before keys were kept, once", async () => {
        const legacy = await pairWith();
        await service.adoptDeviceKey(USER, legacy!.runnerId, KEY);
        expect(db.runners[0]?.deviceKey).toBe(KEY);
        await service.adoptDeviceKey(USER, legacy!.runnerId, "another-key-0123456789");
        expect(db.runners[0]?.deviceKey).toBe(KEY);
    });

    it("ignores a malformed key on the code", async () => {
        const opened = await service.openPairing(USER, { deviceKey: "bad key!" });
        const claimed = await service.claimPairing({ code: opened!.code, name: "A" });
        expect(claimed).not.toBeNull();
        expect(db.runners[0]?.deviceKey).toBeNull();
    });
});

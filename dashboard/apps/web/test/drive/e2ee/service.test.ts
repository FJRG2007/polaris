/**
 * The server half of encrypted Drive (`lib/drive/e2ee/service.ts`) over a fake
 * database. Pinned: served by its own flag, not by sealed chat's rollout, and
 * held rather than off while anything is sealed; the account keys are served
 * whenever it is; turning encryption on is refused without a recovery kit for the current
 * account key; approving a grant from the device that asked is refused; a
 * grant's keys are destroyed when it ends; and a grant opens only its own item.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    served: true,
    account: null as null | { state: string; padding: boolean; dkVersion: number; akVersion: number; signPublicKey: Uint8Array; hpkePublicKey: Uint8Array; envelope: Uint8Array; rootEnvelope: Uint8Array },
    chatKey: { akVersion: 2 } as null | { akVersion: number },
    kit: { akVersion: 2 } as null | { akVersion: number },
    items: [] as Array<{ state: string; _count: { _all: number } }>,
    nodes: 0,
    anyNode: null as null | { id: string },
    anyOn: null as null | { userId: string },
    grants: new Map<string, Record<string, unknown>>()
}));

vi.mock("@/lib/chat/e2ee/flag", () => ({ sealedChatServed: async () => db.served }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") }) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        driveE2eeAccount: {
            findUnique: async () => db.account,
            findFirst: async () => db.anyOn,
            updateMany: async ({ where, data }: { where: { state?: { in: string[] } }; data: { state?: string } }) => {
                if (!db.account || (where.state && !where.state.in.includes(db.account.state))) return { count: 0 };
                Object.assign(db.account, data);
                return { count: 1 };
            }
        },
        chatAccountKey: { findUnique: async () => db.chatKey },
        chatAccountKeyLock: { findFirst: async () => db.kit },
        driveE2eeItem: { groupBy: async () => db.items },
        driveE2eeNode: { count: async () => db.nodes, findFirst: async () => db.anyNode },
        driveE2eeGrant: {
            count: async () => [...db.grants.values()].filter((grant) => grant.status === "pending").length,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const id = `0193b1d2-0000-7000-8000-00000000000${db.grants.size + 1}`;
                db.grants.set(id, { id, status: "pending", ...data });
                return { id };
            },
            findUnique: async ({ where }: { where: { id: string } }) => db.grants.get(where.id) ?? null,
            updateMany: async ({ where, data }: { where: { id?: string; status?: unknown }; data: Record<string, unknown> }) => {
                const grant = where.id ? db.grants.get(where.id) : undefined;
                if (!grant) return { count: 0 };
                const allowed = typeof where.status === "string" ? [where.status] : ((where.status as { in: string[] }).in ?? []);
                if (!allowed.includes(grant.status as string)) return { count: 0 };
                Object.assign(grant, data);
                return { count: 1 };
            }
        }
    }
}));

const service = await import("@/lib/drive/e2ee/service");
const driveKeys = await import("@polaris/chat-crypto/drive-keys");

beforeEach(() => {
    process.env.POLARIS_INTERNAL_DRIVE_E2EE = "1";
    db.served = true;
    db.account = { state: "off", padding: true, dkVersion: 1, akVersion: 2, signPublicKey: new Uint8Array(32), hpkePublicKey: new Uint8Array(1216), envelope: new Uint8Array(61), rootEnvelope: new Uint8Array(1175) };
    db.chatKey = { akVersion: 2 };
    db.kit = { akVersion: 2 };
    db.items = [];
    db.nodes = 0;
    db.anyNode = null;
    db.anyOn = null;
    db.grants.clear();
    service.forgetDriveSealed();
});

describe("turning encryption on", () => {
    it("follows its own flag whatever sealed chat's rollout is, and serves the account keys with it", async () => {
        db.served = false;
        expect(await service.driveE2eeServed()).toBe("on");
        expect(await service.accountKeysServed()).toBe(true);
        expect(await service.turnOn("u1")).toBeNull();
    });

    it("is off with the flag unset and nothing sealed, as on every install today", async () => {
        delete process.env.POLARIS_INTERNAL_DRIVE_E2EE;
        db.served = false;
        expect(await service.driveE2eeServed()).toBe("off");
        expect(await service.accountKeysServed()).toBe(false);
        expect(await service.turnOn("u1")).toBe("unavailable");
    });

    it("is held, not off, with the flag unset while a sealed node or a switched-on account exists", async () => {
        delete process.env.POLARIS_INTERNAL_DRIVE_E2EE;
        db.served = false;
        db.anyNode = { id: "n1" };
        expect(await service.driveE2eeServed()).toBe("held");
        expect(await service.accountKeysServed()).toBe(true);
        service.forgetDriveSealed();
        db.anyNode = null;
        db.anyOn = { userId: "u1" };
        expect(await service.driveE2eeServed()).toBe("held");
    });

    it("refuses without a recovery kit, or with one saved for an older account key", async () => {
        db.kit = null;
        expect(await service.turnOn("u1")).toBe("no-recovery-kit");
        db.kit = { akVersion: 1 };
        expect(await service.turnOn("u1")).toBe("no-recovery-kit");
        expect(db.account?.state).toBe("off");
        db.kit = { akVersion: 2 };
        expect(await service.turnOn("u1")).toBeNull();
        // Nothing migrates the plain Drive, so the switch is on rather than migrating forever.
        expect(db.account?.state).toBe("on");
        expect(await service.turnOn("u1")).toBe("already-on");
    });

    it("turns off only while nothing was purged, reverting only when migrated items are there to bring back", async () => {
        expect(await service.turnOn("u1")).toBeNull();
        db.items = [{ state: "purged", _count: { _all: 1 } }];
        expect(await service.turnOff("u1")).toEqual({ refusal: "purged" });
        db.items = [{ state: "verified", _count: { _all: 3 } }];
        expect(await service.turnOff("u1")).toEqual({ state: "reverting" });
        expect(db.account?.state).toBe("reverting");
    });

    it("refuses to turn off while the encrypted explorer still holds files or folders", async () => {
        expect(await service.turnOn("u1")).toBeNull();
        db.nodes = 2;
        expect(await service.turnOff("u1")).toEqual({ refusal: "has-files" });
        expect(db.account?.state).toBe("on");
        db.nodes = 0;
        expect(await service.turnOff("u1")).toEqual({ state: "off" });
        expect(db.account?.state).toBe("off");
    });

    it("reads a switch left migrating or reverting with an empty ledger as on or off, never as progress", async () => {
        db.account!.state = "migrating";
        expect((await service.accountState("u1")).state).toBe("on");
        db.account!.state = "reverting";
        expect((await service.accountState("u1")).state).toBe("off");
        db.items = [{ state: "plain", _count: { _all: 2 } }];
        expect((await service.accountState("u1")).state).toBe("reverting");
    });
});

describe("agent grants", () => {
    it("needs another device to approve, and opens only its own item until it ends", async () => {
        const requested = await service.requestGrant("u1", { nodeId: "node-1", agent: "polar", requestedFrom: "session-a" });
        if (typeof requested === "string") throw new Error(requested);
        const grant = db.grants.get(requested.id)!;
        // The private half is stored only under the master key.
        expect(grant.privateKey).toBeInstanceOf(Uint8Array);
        expect(grant.privateKeyId).toBeTruthy();

        const itemKey = driveKeys.generateFolderKey();
        const sealedKey = await driveKeys.sealKeyToGrant(grant.publicKey as Uint8Array, itemKey, { grantId: requested.id, nodeId: "node-1" });
        expect(await service.approveGrant({ userId: "u1", deviceId: "session-a" }, requested.id, sealedKey)).toBe("same-device");
        expect(await service.approveGrant({ userId: "u2", deviceId: "session-b" }, requested.id, sealedKey)).toBe("not-found");
        expect(await service.approveGrant({ userId: "u1", deviceId: "session-b" }, requested.id, sealedKey)).toBeNull();

        expect(await service.activeGrantKeys("u1", requested.id, "node-2")).toBeNull();
        const keys = await service.activeGrantKeys("u1", requested.id, "node-1");
        expect(keys).not.toBeNull();
        expect(await driveKeys.openKeyFromGrant(keys!.privateKey, keys!.sealedKey, { grantId: requested.id, nodeId: "node-1" })).toEqual(itemKey);

        expect(await service.endGrant("u1", requested.id, "revoked")).toBe(true);
        expect(grant.privateKey).toBeNull();
        expect(grant.sealedKey).toBeNull();
        expect(await service.activeGrantKeys("u1", requested.id, "node-1")).toBeNull();
    });

    it("asks for nothing while encrypted Drive is held", async () => {
        process.env.POLARIS_INTERNAL_DRIVE_E2EE = "0";
        expect(await service.requestGrant("u1", { nodeId: "n", agent: "mcp", requestedFrom: "s" })).toBe("unavailable");
    });
});

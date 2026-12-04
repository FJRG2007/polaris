/**
 * The server half of a new device reaching the account key
 * (`device-handover.ts`): strict answers carry the compared code, the first
 * answer wins, the mode moves only on a newer signed revision, and Remove ends
 * the request's session.
 */

import * as account from "@polaris/chat-crypto/account-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as handover from "@polaris/chat-crypto/device-handover";
import { offerCommitment } from "@polaris/chat-crypto/qr-approval";

interface Request {
    id: string;
    userId: string;
    sessionId: string;
    newDeviceId: string;
    publicKey: Buffer;
    answeredAt: Date | null;
    deniedAt: Date | null;
    envelope: Buffer | null;
}

const db = vi.hoisted(() => ({
    trust: null as null | { userId: string; mode: string; revision: number; akVersion: number; signature: Buffer },
    key: null as null | { akVersion: number; signPublicKey: Buffer },
    requests: [] as Request[],
    revoked: [] as string[],
    announced: 0
}));

const matches = (row: Request, where: Record<string, unknown>) =>
    Object.entries(where).every(([field, want]) => {
        const value = (row as unknown as Record<string, unknown>)[field];
        if (want && typeof want === "object" && "not" in want) return value !== (want as { not: unknown }).not;
        return value === want;
    });

vi.mock("@polaris/db", () => ({
    prisma: {
        e2eeDeviceTrust: {
            findUnique: async () => db.trust,
            create: async ({ data }: { data: NonNullable<typeof db.trust> }) => (db.trust = data),
            updateMany: async ({ where, data }: { where: { revision: { lt: number } }; data: NonNullable<typeof db.trust> }) => {
                if (!db.trust || db.trust.revision >= where.revision.lt) return { count: 0 };
                db.trust = { ...db.trust, ...data };
                return { count: 1 };
            }
        },
        chatAccountKey: { findUnique: async () => db.key },
        e2eeDeviceKeyRequest: {
            findFirst: async ({ where }: { where: Record<string, unknown> }) => db.requests.find((row) => matches(row, where)) ?? null,
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Request> }) => {
                const hit = db.requests.filter((row) => matches(row, where));
                for (const row of hit) Object.assign(row, data);
                return { count: hit.length };
            },
            findMany: async () => [],
            deleteMany: async () => ({ count: 0 })
        },
        mlsDevice: { findMany: async () => [] }
    }
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: () => void db.announced++ }));
vi.mock("@/lib/session-directory", () => ({ describeOrigin: () => "Chrome on Android", revokeUserSession: async (_userId: string, sessionId: string) => void db.revoked.push(sessionId) }));
vi.mock("./account-key-rotation", () => ({ requestRotation: async () => undefined }));
vi.mock("@/lib/chat/e2ee/account-key-rotation", () => ({ requestRotation: async () => undefined }));

const server = await import("@/lib/chat/e2ee/device-handover");

const USER = "0190f5f0-0000-7000-8000-000000000001";
const NEW_SESSION = "0190f5f0-0000-7000-8000-0000000000a1";
const OLD_SESSION = "0190f5f0-0000-7000-8000-0000000000b2";
const TRANSFER = { akVersion: 1, approverDeviceId: "desk", envelope: "AAAA", signature: "BBBB" };

async function request(): Promise<Request> {
    const { seed, newDeviceId } = handover.newOfferSeed();
    const offer = await handover.offerFromSeed(seed, newDeviceId);
    const row: Request = {
        id: "0190f5f0-0000-7000-8000-00000000c0de",
        userId: USER,
        sessionId: NEW_SESSION,
        newDeviceId,
        publicKey: Buffer.from(offer.publicKey),
        answeredAt: null,
        deniedAt: null,
        envelope: null
    };
    db.requests.push(row);
    return row;
}

async function signedTrust(accountKey: Uint8Array, mode: handover.DeviceTrustMode, revision: number) {
    const signature = await handover.signTrustStatement(accountKey, { userId: USER, mode, revision, akVersion: 1 });
    return { mode, revision, akVersion: 1, signature };
}

beforeEach(() => {
    db.trust = null;
    db.key = null;
    db.requests = [];
    db.revoked = [];
    db.announced = 0;
});

describe("device hand-over on the server", () => {
    it("answers in convenient mode with no code, and only the first answer wins", async () => {
        const row = await request();
        await server.answer(USER, OLD_SESSION, row.id, TRANSFER);
        expect(row.answeredAt).toBeInstanceOf(Date);
        await expect(server.answer(USER, OLD_SESSION, row.id, TRANSFER)).rejects.toMatchObject({ reason: "answered" });
        // The device that asked cannot answer itself.
        await expect(server.answer(USER, NEW_SESSION, row.id, TRANSFER)).rejects.toMatchObject({ reason: "unknown" });
    });

    it("in strict mode refuses an answer without the code the new device shows, and takes the right one", async () => {
        const accountKey = account.generateAccountKey();
        db.key = { akVersion: 1, signPublicKey: Buffer.from((await account.accountPublicKeys(accountKey)).signPublicKey) };
        await server.setDeviceTrust(USER, await signedTrust(accountKey, "strict", 1));
        expect(await server.serverMode(USER)).toBe("strict");

        const row = await request();
        await expect(server.answer(USER, OLD_SESSION, row.id, TRANSFER)).rejects.toMatchObject({ reason: "code" });
        await expect(server.answer(USER, OLD_SESSION, row.id, TRANSFER, "0000 0000 0000")).rejects.toMatchObject({ reason: "code" });
        const code = await handover.handoverCode(await offerCommitment(row.id, row.newDeviceId, new Uint8Array(row.publicKey)));
        await server.answer(USER, OLD_SESSION, row.id, TRANSFER, code);
        expect(row.answeredAt).toBeInstanceOf(Date);
    });

    it("moves the mode only on a newer revision signed with the account key", async () => {
        const accountKey = account.generateAccountKey();
        db.key = { akVersion: 1, signPublicKey: Buffer.from((await account.accountPublicKeys(accountKey)).signPublicKey) };
        await server.setDeviceTrust(USER, await signedTrust(accountKey, "strict", 2));
        // A replay of an older convenient statement changes nothing.
        await expect(server.setDeviceTrust(USER, await signedTrust(accountKey, "convenient", 1))).rejects.toMatchObject({ reason: "stale" });
        // Signed by another key: refused.
        await expect(server.setDeviceTrust(USER, await signedTrust(account.generateAccountKey(), "convenient", 3))).rejects.toMatchObject({ reason: "signature" });
        expect(await server.serverMode(USER)).toBe("strict");
        await server.setDeviceTrust(USER, await signedTrust(accountKey, "convenient", 3));
        expect(await server.serverMode(USER)).toBe("convenient");
    });

    it("Remove closes the request and ends the session that asked", async () => {
        const row = await request();
        await server.remove(USER, OLD_SESSION, row.id);
        expect(row.deniedAt).toBeInstanceOf(Date);
        expect(db.revoked).toEqual([NEW_SESSION]);
        // A device cannot remove itself through this path, nor another account's request.
        await expect(server.remove(USER, NEW_SESSION, row.id)).rejects.toMatchObject({ reason: "unknown" });
        await expect(server.remove("someone-else", OLD_SESSION, row.id)).rejects.toMatchObject({ reason: "unknown" });
    });
});

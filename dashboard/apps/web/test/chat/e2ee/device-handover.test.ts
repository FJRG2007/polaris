/**
 * The server half of a new device reaching the account key
 * (`device-handover.ts`): strict answers carry the compared code, the first
 * answer wins, the mode moves only on a newer signed revision, Remove ends
 * the request's session, and a device handed the key raises nothing beyond its
 * sign-in alert in convenient mode (BUG-0318); strict says it waits.
 */

import * as account from "@polaris/chat-crypto/account-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as handover from "@polaris/chat-crypto/device-handover";
import {
    encodeQrApproval,
    offerCommitment,
    sealQrApproval
} from "@polaris/chat-crypto/qr-approval";

interface Request {
    id: string;
    userId: string;
    sessionId: string;
    newDeviceId: string;
    publicKey: Buffer;
    origin: string;
    answeredAt: Date | null;
    deniedAt: Date | null;
    envelope: Buffer | null;
    announcedAt: Date | null;
    createdAt?: Date;
}

const db = vi.hoisted(() => ({
    trust: null as null | {
        userId: string;
        mode: string;
        revision: number;
        akVersion: number;
        signature: Buffer;
    },
    key: null as null | { akVersion: number; signPublicKey: Buffer },
    requests: [] as Request[],
    revoked: [] as string[],
    announced: 0,
    states: new Map<string, { userId: string; keyDeviceAnnouncedAt: Date | null }>(),
    alerts: [] as { origin: string; strict: boolean; sessionId?: string }[],
    alertLands: true,
    devices: [] as { device: string; sessionId: string }[],
    openSessions: [] as string[],
    nextId: 1
}));

const matches = (row: Request, where: Record<string, unknown>) =>
    Object.entries(where).every(([field, want]) => {
        const value = (row as unknown as Record<string, unknown>)[field];
        if (want && typeof want === "object" && "not" in want)
            return value !== (want as { not: unknown }).not;
        if (want && typeof want === "object" && "gt" in want)
            return value instanceof Date && value > (want as { gt: Date }).gt;
        return value === want;
    });

vi.mock("@polaris/db", () => ({
    prisma: {
        e2eeDeviceTrust: {
            findUnique: async () => db.trust,
            create: async ({ data }: { data: NonNullable<typeof db.trust> }) => (db.trust = data),
            updateMany: async ({
                where,
                data
            }: {
                where: { revision: { lt: number } };
                data: NonNullable<typeof db.trust>;
            }) => {
                if (!db.trust || db.trust.revision >= where.revision.lt) return { count: 0 };
                db.trust = { ...db.trust, ...data };
                return { count: 1 };
            }
        },
        chatAccountKey: { findUnique: async () => db.key },
        sessionState: {
            findUnique: async ({ where }: { where: { sessionId: string } }) =>
                db.states.get(where.sessionId) ?? null,
            updateMany: async ({
                where,
                data
            }: {
                where: { sessionId: string; userId: string };
                data: { keyDeviceAnnouncedAt: Date };
            }) => {
                const state = db.states.get(where.sessionId);
                if (!state || state.userId !== where.userId || state.keyDeviceAnnouncedAt)
                    return { count: 0 };
                state.keyDeviceAnnouncedAt = data.keyDeviceAnnouncedAt;
                return { count: 1 };
            }
        },
        session: {
            findMany: async () => db.openSessions.map((id) => ({ id })),
            count: async () => 1,
            findUnique: async () => ({ ipAddress: "203.0.113.7", userAgent: "Safari" })
        },
        e2eeDeviceKeyRequest: {
            findUnique: async ({
                where
            }: {
                where: { userId_newDeviceId: { userId: string; newDeviceId: string } };
            }) =>
                db.requests.find(
                    (row) =>
                        row.userId === where.userId_newDeviceId.userId &&
                        row.newDeviceId === where.userId_newDeviceId.newDeviceId
                ) ?? null,
            create: async ({
                data
            }: {
                data: Omit<Request, "id" | "answeredAt" | "deniedAt" | "envelope">;
            }) => {
                const row: Request = {
                    ...data,
                    id: `request-${db.nextId++}`,
                    answeredAt: null,
                    deniedAt: null,
                    envelope: null,
                    announcedAt: data.announcedAt ?? null
                };
                db.requests.push(row);
                return row;
            },
            update: async () => undefined,
            findFirst: async ({ where }: { where: Record<string, unknown> }) =>
                db.requests.find((row) => matches(row, where)) ?? null,
            updateMany: async ({
                where,
                data
            }: {
                where: Record<string, unknown>;
                data: Partial<Request>;
            }) => {
                const hit = db.requests.filter((row) => matches(row, where));
                for (const row of hit) Object.assign(row, data);
                return { count: hit.length };
            },
            findMany: async ({ where }: { where: Record<string, unknown> }) =>
                db.requests
                    .filter((row) => matches(row, where))
                    .map((row) => ({ id: row.id, origin: row.origin, answeredAt: row.answeredAt })),
            deleteMany: async () => ({ count: 0 })
        },
        mlsDevice: {
            findMany: async () => db.devices,
            deleteMany: async ({ where }: { where: { device: { in: string[] } } }) => {
                db.devices = db.devices.filter((row) => !where.device.in.includes(row.device));
                return { count: 0 };
            }
        },
        mlsKeyPackage: { deleteMany: async () => ({ count: 0 }) },
        $transaction: async (writes: Promise<unknown>[]) => Promise.all(writes)
    }
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: () => void db.announced++ }));
vi.mock("@/lib/session-directory", () => ({
    describeOrigin: () => "Chrome on Android",
    revokeUserSession: async (_userId: string, sessionId: string) => void db.revoked.push(sessionId)
}));
const rotation = vi.hoisted(() => ({ requestRotation: vi.fn(async () => undefined) }));
vi.mock("./account-key-rotation", () => rotation);
vi.mock("@/lib/chat/e2ee/account-key-rotation", () => rotation);
vi.mock("@/lib/notifications/security-events", () => ({
    notifyKeyDeviceAdded: async (
        _userId: string,
        origin: string,
        _at: Date,
        strict: boolean,
        sessionId?: string
    ) => {
        db.alerts.push({ origin, strict, sessionId });
        return db.alertLands;
    }
}));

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
        origin: "Chrome on Android",
        answeredAt: null,
        deniedAt: null,
        envelope: null,
        announcedAt: null
    };
    db.requests.push(row);
    return row;
}

async function signedTrust(
    accountKey: Uint8Array,
    mode: handover.DeviceTrustMode,
    revision: number
) {
    const signature = await handover.signTrustStatement(accountKey, {
        userId: USER,
        mode,
        revision,
        akVersion: 1
    });
    return { mode, revision, akVersion: 1, signature };
}

beforeEach(() => {
    db.trust = null;
    db.key = null;
    db.requests = [];
    db.revoked = [];
    db.announced = 0;
    db.states = new Map([[NEW_SESSION, { userId: USER, keyDeviceAnnouncedAt: null }]]);
    db.alerts = [];
    db.alertLands = true;
    db.devices = [];
    db.openSessions = [];
    db.nextId = 1;
});

/** A request from `sessionId` with a fresh key, as a browser whose storage was cleared would make. */
async function ask(sessionId = NEW_SESSION): Promise<Request> {
    const { seed, newDeviceId } = handover.newOfferSeed();
    const offer = await handover.offerFromSeed(seed, newDeviceId);
    const { requestId } = await server.openRequest(USER, sessionId, newDeviceId, offer.publicKey);
    return db.requests.find((row) => row.id === requestId)!;
}

describe("one new device, one notice: its sign-in alert (BUG-0313, BUG-0318)", () => {
    it("in convenient mode raises nothing of its own and marks the session told, for this request and every later one", async () => {
        const first = await ask();
        expect(db.alerts).toEqual([]);
        expect(first.announcedAt).toBeInstanceOf(Date);
        expect(db.states.get(NEW_SESSION)?.keyDeviceAnnouncedAt).toBeInstanceOf(Date);
        await server.answer(USER, OLD_SESSION, first.id, TRANSFER);

        // The same phone asks again with a new key - storage cleared, or catching up on a rotation.
        const again = await ask();
        expect(again.id).not.toBe(first.id);
        expect(again.announcedAt).toBeInstanceOf(Date);
        expect(db.alerts).toEqual([]);
    });

    it("a new session is no different: still nothing beyond its sign-in alert", async () => {
        await ask();
        db.states.set(OLD_SESSION, { userId: USER, keyDeviceAnnouncedAt: null });
        await ask(OLD_SESSION);
        expect(db.alerts).toEqual([]);
    });

    it('never lists a device for the retired "New device added" notice', async () => {
        const row = await ask();
        await server.answer(USER, OLD_SESSION, row.id, TRANSFER);
        expect(await server.added(USER, OLD_SESSION)).toEqual([]);
        expect(await server.added(USER, "0190f5f0-0000-7000-8000-0000000000c3")).toEqual([]);
    });

    it("in strict mode says so on every request, since each one waits for an approval", async () => {
        const accountKey = account.generateAccountKey();
        db.key = {
            akVersion: 1,
            signPublicKey: Buffer.from((await account.accountPublicKeys(accountKey)).signPublicKey)
        };
        await server.setDeviceTrust(USER, await signedTrust(accountKey, "strict", 1));
        await ask();
        await ask();
        expect(db.alerts.map((alert) => alert.strict)).toEqual([true, true]);
    });
});

describe("device hand-over on the server", () => {
    it("answers in convenient mode with no code, and only the first answer wins", async () => {
        const row = await request();
        await server.answer(USER, OLD_SESSION, row.id, TRANSFER);
        expect(row.answeredAt).toBeInstanceOf(Date);
        await expect(server.answer(USER, OLD_SESSION, row.id, TRANSFER)).rejects.toMatchObject({
            reason: "answered"
        });
        // The device that asked cannot answer itself.
        await expect(server.answer(USER, NEW_SESSION, row.id, TRANSFER)).rejects.toMatchObject({
            reason: "unknown"
        });
    });

    it("in strict mode refuses an answer without the code the new device shows, and takes the right one", async () => {
        const accountKey = account.generateAccountKey();
        db.key = {
            akVersion: 1,
            signPublicKey: Buffer.from((await account.accountPublicKeys(accountKey)).signPublicKey)
        };
        await server.setDeviceTrust(USER, await signedTrust(accountKey, "strict", 1));
        expect(await server.serverMode(USER)).toBe("strict");

        const row = await request();
        await expect(server.answer(USER, OLD_SESSION, row.id, TRANSFER)).rejects.toMatchObject({
            reason: "code"
        });
        await expect(
            server.answer(USER, OLD_SESSION, row.id, TRANSFER, "0000 0000 0000")
        ).rejects.toMatchObject({ reason: "code" });
        const code = await handover.handoverCode(
            await offerCommitment(row.id, row.newDeviceId, new Uint8Array(row.publicKey))
        );
        expect(db.alerts).toEqual([]);
        await server.answer(USER, OLD_SESSION, row.id, TRANSFER, code);
        expect(row.answeredAt).toBeInstanceOf(Date);
        // The notice that said it was waiting now says it reads the chats, in place: no banner as well.
        expect(db.alerts).toEqual([
            { origin: "Chrome on Android", strict: false, sessionId: NEW_SESSION }
        ]);
        expect(row.announcedAt).toBeInstanceOf(Date);
    });

    it("in convenient mode an answer raises nothing more: the request already told the account", async () => {
        const row = await request();
        await server.answer(USER, OLD_SESSION, row.id, TRANSFER);
        expect(db.alerts).toEqual([]);
    });

    it("moves the mode only on a newer revision signed with the account key", async () => {
        const accountKey = account.generateAccountKey();
        db.key = {
            akVersion: 1,
            signPublicKey: Buffer.from((await account.accountPublicKeys(accountKey)).signPublicKey)
        };
        await server.setDeviceTrust(USER, await signedTrust(accountKey, "strict", 2));
        // A replay of an older convenient statement changes nothing.
        await expect(
            server.setDeviceTrust(USER, await signedTrust(accountKey, "convenient", 1))
        ).rejects.toMatchObject({ reason: "stale" });
        // Signed by another key: refused.
        await expect(
            server.setDeviceTrust(
                USER,
                await signedTrust(account.generateAccountKey(), "convenient", 3)
            )
        ).rejects.toMatchObject({ reason: "signature" });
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
        await expect(server.remove(USER, NEW_SESSION, row.id)).rejects.toMatchObject({
            reason: "unknown"
        });
        await expect(server.remove("someone-else", OLD_SESSION, row.id)).rejects.toMatchObject({
            reason: "unknown"
        });
    });
});

describe("sessions ended", () => {
    it("retire the sealed devices they carried and tell the account's screens, once", async () => {
        db.devices = [
            { device: "phone", sessionId: NEW_SESSION },
            { device: "desk", sessionId: OLD_SESSION }
        ];
        db.openSessions = [OLD_SESSION];
        await server.sessionsEnded(USER);
        expect(db.devices.map((row) => row.device)).toEqual(["desk"]);
        expect(db.announced).toBe(1);
    });

    it("are announced even when asking for a new account key fails", async () => {
        db.devices = [{ device: "phone", sessionId: NEW_SESSION }];
        db.requests = [{ ...(await request()), answeredAt: new Date() }];
        db.openSessions = [];
        rotation.requestRotation.mockRejectedValueOnce(new Error("database"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await server.sessionsEnded(USER);
        expect(rotation.requestRotation).toHaveBeenCalled();
        expect(db.announced).toBe(1);
        quiet.mockRestore();
    });

    it("tell nobody when no sealed device went with them", async () => {
        db.devices = [{ device: "desk", sessionId: OLD_SESSION }];
        db.openSessions = [OLD_SESSION];
        await server.sessionsEnded(USER);
        db.devices = [];
        await server.sessionsEnded(USER);
        expect(db.announced).toBe(0);
    });
});

describe("the hand-over route's body", () => {
    it("takes an answer from a device that names itself by its sealed-chat device id", async () => {
        const { keysBody } = await import("@/lib/chat/e2ee/schemas");
        const row = await request();
        const accountKey = account.generateAccountKey();
        // What `browserDeviceId` makes: a UUID without its dashes, not a session's UUID.
        const approverDeviceId = crypto.randomUUID().replaceAll("-", "");
        const approval = await sealQrApproval({
            accountKey,
            akVersion: 1,
            userId: USER,
            flowId: row.id,
            approverDeviceId,
            offerPublicKey: new Uint8Array(row.publicKey),
            scanned: {
                commitment: await offerCommitment(
                    row.id,
                    row.newDeviceId,
                    new Uint8Array(row.publicKey)
                ),
                newDeviceId: row.newDeviceId
            }
        });
        const transfer = encodeQrApproval(approval);
        expect(
            keysBody.safeParse({ op: "handover-answer", requestId: row.id, transfer }).success
        ).toBe(true);
        expect(
            keysBody.safeParse({
                op: "handover-answer",
                requestId: row.id,
                transfer,
                confirmedCode: "1234 5678 9012"
            }).success
        ).toBe(true);
        // Still a checked shape: an approver id that is a path, or a cut envelope, is refused.
        expect(
            keysBody.safeParse({
                op: "handover-answer",
                requestId: row.id,
                transfer: { ...transfer, approverDeviceId: "../desk" }
            }).success
        ).toBe(false);
        expect(
            keysBody.safeParse({
                op: "handover-answer",
                requestId: row.id,
                transfer: { ...transfer, envelope: transfer.envelope.slice(1) }
            }).success
        ).toBe(false);
    });
});

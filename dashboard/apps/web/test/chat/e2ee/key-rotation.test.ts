/**
 * Account key rotation (VULN-0058), both halves together: the browser steps
 * (`key-rotation-client.ts`, real crypto, the real IndexedDB device locks)
 * against the real server module (`account-key-rotation.ts`) over an
 * in-memory database, with OPAQUE stubbed as in `account-key-client.test.ts`.
 *
 * Pinned: the new generation opens the old one and never the reverse; the
 * password lock moves to the new key only with the commit; a Drive key moves
 * with it and the old one stays reachable; a start is refused without the
 * current key's signature and a commit without the new key's; and every
 * interruption - before the start, between start and commit, after a commit
 * whose answer was lost - ends in either the old key untouched or the new key
 * on this browser, never in neither.
 */

import "fake-indexeddb/auto";
import * as locks from "@polaris/chat-crypto/locks";
import { FakeKeyLog } from "./support/fake-key-log";
import * as account from "@polaris/chat-crypto/account-key";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as generations from "@polaris/chat-crypto/generations";
import * as passwordLock from "@polaris/chat-crypto/password-lock";

let passwordSecret = new Uint8Array(32).fill(3);

vi.mock("@polaris/chat-crypto/password-lock", async (original) => {
    const real = await original<typeof import("@polaris/chat-crypto/password-lock")>();
    return {
        ...real,
        startPasswordLogin: async () => ({ state: "s", startLoginRequest: "r".repeat(32) }),
        finishPasswordLogin: async () => ({
            finishLoginRequest: "f".repeat(32),
            lockKey: await locks.importLockSecret(passwordSecret)
        })
    };
});
vi.mock(
    "@/lib/chat/e2ee/password-worker-client",
    () => import("@polaris/chat-crypto/password-lock")
);

type Row = Record<string, unknown>;
const db = {
    keys: new Map<string, Row>(),
    rotations: new Map<string, Row>(),
    locks: new Map<string, Row>(),
    generations: new Map<string, Row>(),
    drive: new Map<string, Row>(),
    driveGenerations: new Map<string, Row>()
};
let appended: { userId: string; akVersion: number }[] = [];
let keyLogFake: FakeKeyLog;

const lockKey = (w: { userId: string; kind: string; lockId: string }) =>
    `${w.userId}/${w.kind}/${w.lockId}`;
const matches = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => row[k] === v);
const updateMany =
    (table: Map<string, Row>) =>
    async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const [id, row] of table)
            if (matches(row, where)) (table.set(id, { ...row, ...data }), count++);
        return { count };
    };

vi.mock("@polaris/db", () => ({
    prisma: {
        chatAccountKey: {
            findUnique: async ({ where }: { where: { userId: string } }) =>
                db.keys.get(where.userId) ?? null,
            updateMany: updateMany(db.keys)
        },
        chatAccountKeyRotation: {
            findUnique: async ({ where }: { where: { userId: string } }) =>
                db.rotations.get(where.userId) ?? null,
            update: async ({ where, data }: { where: { userId: string }; data: Row }) =>
                db.rotations.set(where.userId, { ...db.rotations.get(where.userId), ...data }),
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { userId: string };
                create: Row;
                update: Row;
            }) =>
                db.rotations.set(
                    where.userId,
                    db.rotations.has(where.userId)
                        ? { ...db.rotations.get(where.userId), ...update }
                        : create
                ),
            updateMany: updateMany(db.rotations),
            deleteMany: async ({ where }: { where: Row }) => {
                for (const [id, row] of db.rotations)
                    if (matches(row, where)) db.rotations.delete(id);
                return { count: 1 };
            }
        },
        chatAccountKeyLock: {
            findUnique: async ({
                where
            }: {
                where: { userId_kind_lockId: { userId: string; kind: string; lockId: string } };
            }) => db.locks.get(lockKey(where.userId_kind_lockId)) ?? null,
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { userId_kind_lockId: { userId: string; kind: string; lockId: string } };
                create: Row;
                update: Row;
            }) => {
                const id = lockKey(where.userId_kind_lockId);
                db.locks.set(id, db.locks.has(id) ? { ...db.locks.get(id), ...update } : create);
            }
        },
        chatAccountKeyGeneration: {
            upsert: async ({
                where,
                create
            }: {
                where: { userId_akVersion: { userId: string; akVersion: number } };
                create: Row;
            }) =>
                db.generations.set(
                    `${where.userId_akVersion.userId}/${where.userId_akVersion.akVersion}`,
                    create
                ),
            findMany: async ({ where }: { where: { userId: string } }) =>
                [...db.generations.values()]
                    .filter((row) => row.userId === where.userId)
                    .sort((a, b) => (b.akVersion as number) - (a.akVersion as number))
        },
        driveE2eeAccount: {
            findUnique: async ({ where }: { where: { userId: string } }) =>
                db.drive.get(where.userId) ?? null,
            updateMany: updateMany(db.drive)
        },
        driveE2eeKeyGeneration: {
            upsert: async ({
                where,
                create
            }: {
                where: { userId_dkVersion: { userId: string; dkVersion: number } };
                create: Row;
            }) =>
                db.driveGenerations.set(
                    `${where.userId_dkVersion.userId}/${where.userId_dkVersion.dkVersion}`,
                    create
                ),
            findMany: async ({ where }: { where: { userId: string } }) =>
                [...db.driveGenerations.values()]
                    .filter((row) => row.userId === where.userId)
                    .sort((a, b) => (b.dkVersion as number) - (a.dkVersion as number))
        },
        // Interactive only, as the module uses it: the callback runs against this same fake.
        $transaction: async (run: (tx: unknown) => Promise<unknown>) =>
            run((await import("@polaris/db")).prisma)
    }
}));
vi.mock("../../../src/lib/chat/e2ee/key-log", () => ({
    appendEntry: async (entry: {
        userId: string;
        akVersion: number;
        signPublicKey: Uint8Array;
        hpkePublicKey: Uint8Array;
    }) => {
        appended.push({ userId: entry.userId, akVersion: entry.akVersion });
        await keyLogFake.append(entry);
        return true;
    }
}));

const rotation = await import("../../../src/lib/chat/e2ee/account-key-rotation");
const rotationClient = await import("../../../src/lib/chat/e2ee/key-rotation-client");
const client = await import("../../../src/lib/chat/e2ee/account-key-client");
const driveClient = await import("../../../src/lib/drive/e2ee/key-client");

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const bytes = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));
const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let userId: string;
let counter = 0;
/** Ops whose answer is lost after the server acted (the browser sees a failure). */
let loseAnswerOf: string | null = null;
let wrongPassword = false;
/** The route's "confirm it is you first" answer (`handleKeys`, rotate-start). */
let stepUpOwed = false;

function currentKey() {
    const row = db.keys.get(userId)!;
    return {
        akVersion: row.akVersion as number,
        signPublicKey: text(row.signPublicKey as Uint8Array),
        hpkePublicKey: text(row.hpkePublicKey as Uint8Array)
    };
}

async function keysRoute(body: Record<string, unknown>): Promise<Response> {
    switch (body.op) {
        case "state": {
            const passwordRow = db.locks.get(`${userId}/password/password`);
            return reply({
                userId,
                adopted: true,
                accountKey: db.keys.has(userId)
                    ? { ...currentKey(), hasPasswordLock: Boolean(passwordRow), passkeyLocks: [] }
                    : null
            });
        }
        case "unlock-start":
            return reply({
                loginId: "00000000-0000-4000-8000-000000000000",
                loginResponse: "x".repeat(32),
                userId
            });
        case "unlock-finish": {
            if (wrongPassword) return reply({ error: "refused" }, 401);
            const lock = body.passwordLock as { akVersion: number; envelope: string } | undefined;
            if (
                lock &&
                !(await rotation.putPendingPasswordLock(
                    userId,
                    lock.akVersion,
                    bytes(lock.envelope)
                ))
            )
                db.locks.set(`${userId}/password/password`, {
                    userId,
                    kind: "password",
                    lockId: "password",
                    akVersion: lock.akVersion,
                    envelope: bytes(lock.envelope)
                });
            const row = db.locks.get(`${userId}/password/password`);
            return reply({
                passwordLock: row
                    ? { akVersion: row.akVersion, envelope: text(row.envelope as Uint8Array) }
                    : null
            });
        }
        case "rotate-start": {
            if (stepUpOwed) return reply({ error: "step-up" }, 403);
            const drive = body.drive as Record<string, string | number> | undefined;
            const result = await rotation.startRotation(userId, {
                fromVersion: body.fromVersion as number,
                toVersion: body.toVersion as number,
                signPublicKey: bytes(body.signPublicKey as string),
                hpkePublicKey: bytes(body.hpkePublicKey as string),
                sealedUnderNext: bytes(body.sealedUnderNext as string),
                handoverSignature: bytes(body.handoverSignature as string),
                drive: drive && {
                    dkVersion: drive.dkVersion as number,
                    signPublicKey: bytes(drive.signPublicKey as string),
                    hpkePublicKey: bytes(drive.hpkePublicKey as string),
                    envelope: bytes(drive.envelope as string),
                    rootEnvelope: bytes(drive.rootEnvelope as string),
                    sealedUnderNext: bytes(drive.sealedUnderNext as string)
                }
            });
            return result === "started" ? reply({ started: true }) : reply({ error: result }, 409);
        }
        case "rotate-commit": {
            const result = await rotation.commitRotation(userId, {
                toVersion: body.toVersion as number,
                confirmation: bytes(body.confirmation as string)
            });
            if (loseAnswerOf === "rotate-commit") return reply({ error: "gone" }, 502);
            return result === "committed"
                ? reply({ committed: true })
                : reply({ error: result }, 409);
        }
        case "rotation-state": {
            const pending = await rotation.pendingRotation(userId);
            return reply({
                requested: await rotation.rotationRequested(userId),
                pending: pending && {
                    toVersion: pending.toVersion,
                    hasPasswordLock: pending.hasPasswordLock
                }
            });
        }
        case "generations": {
            const found = await rotation.generations(userId);
            return reply({
                account: found.account.map((g) => ({
                    ...g,
                    signPublicKey: text(g.signPublicKey),
                    hpkePublicKey: text(g.hpkePublicKey),
                    sealedUnderNext: text(g.sealedUnderNext),
                    handoverSignature: text(g.handoverSignature)
                })),
                drive: found.drive.map((g) => ({
                    ...g,
                    signPublicKey: text(g.signPublicKey),
                    hpkePublicKey: text(g.hpkePublicKey),
                    rootEnvelope: text(g.rootEnvelope),
                    rootSignature: g.rootSignature ? text(g.rootSignature) : null,
                    sealedUnderNext: text(g.sealedUnderNext)
                }))
            });
        }
    }
    return reply({ error: "unknown" }, 400);
}

function driveRoute(body: Record<string, unknown>): Response {
    const row = db.drive.get(userId);
    if (body.op === "create-drive-key") {
        const { op: _op, ...key } = body as Record<string, string | number>;
        db.drive.set(userId, {
            userId,
            dkVersion: key.dkVersion,
            akVersion: key.akVersion,
            signPublicKey: bytes(key.signPublicKey as string),
            hpkePublicKey: bytes(key.hpkePublicKey as string),
            envelope: bytes(key.envelope as string),
            rootEnvelope: bytes(key.rootEnvelope as string),
            rootSignature: key.rootSignature ? bytes(key.rootSignature as string) : null
        });
        return reply({ created: true });
    }
    // An empty tree: a root is proved by its signature, or a carried-over one by the generation it came from.
    if (body.op === "nodes") return reply({ nodes: [], next: null });
    if (body.op === "sign-root") {
        if (!row || row.rootSignature) return reply({ error: "stale" }, 409);
        row.rootSignature = bytes(body.rootSignature as string);
        return reply({ signed: true });
    }
    return reply({
        userId,
        served: "on",
        state: "off",
        padding: true,
        hasRecoveryKit: false,
        akVersion: db.keys.get(userId)?.akVersion ?? null,
        items: { plain: 0, sealed: 0, verified: 0, purged: 0 },
        key: row && {
            dkVersion: row.dkVersion,
            akVersion: row.akVersion,
            signPublicKey: text(row.signPublicKey as Uint8Array),
            hpkePublicKey: text(row.hpkePublicKey as Uint8Array),
            envelope: text(row.envelope as Uint8Array),
            rootEnvelope: text(row.rootEnvelope as Uint8Array),
            rootSignature: row.rootSignature ? text(row.rootSignature as Uint8Array) : null
        }
    });
}

async function respond(url: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(init.body as string);
    if (String(url).includes("/api/e2ee/key-log"))
        return reply(await keyLogFake.answer(userId, body));
    if (String(url).includes("/api/drive/e2ee")) return driveRoute(body);
    return keysRoute(body);
}

/** An account on generation 1 whose key this browser holds; with a password lock when asked. */
async function accountOnFirstKey(options: { password?: boolean } = {}): Promise<Uint8Array> {
    const accountKey = account.generateAccountKey();
    const keys = await account.accountPublicKeys(accountKey);
    db.keys.set(userId, {
        userId,
        akVersion: 1,
        signPublicKey: keys.signPublicKey,
        hpkePublicKey: keys.hpkePublicKey,
        rotateRequestedAt: null
    });
    await keyLogFake.append({ userId, akVersion: 1, ...keys });
    await deviceLock.createDeviceLock(client.deviceStore(), userId, accountKey, 1);
    if (options.password) {
        const envelope = await passwordLock.sealWithPassword(
            accountKey,
            await locks.importLockSecret(passwordSecret),
            userId,
            1
        );
        db.locks.set(`${userId}/password/password`, {
            userId,
            kind: "password",
            lockId: "password",
            akVersion: 1,
            envelope
        });
    }
    return accountKey;
}

async function heldOnThisBrowser() {
    return deviceLock.openDeviceLock(client.deviceStore(), userId);
}

beforeEach(async () => {
    for (const table of Object.values(db)) table.clear();
    appended = [];
    loseAnswerOf = null;
    wrongPassword = false;
    stepUpOwed = false;
    passwordSecret = new Uint8Array(32).fill(3);
    keyLogFake = await FakeKeyLog.create();
    counter++;
    userId = `0190a1b2-0000-7000-8000-${String(counter).padStart(12, "0")}`;
    vi.stubGlobal("fetch", respond);
});

describe("rotating the account key", () => {
    it("moves the account and this browser onto generation 2, logs it, and keeps generation 1 inside it", async () => {
        const first = await accountOnFirstKey();
        await rotation.requestRotation(userId);
        expect((await rotationClient.rotationStatus())?.requested).toBe(true);

        expect(await rotationClient.rotateAccountKey()).toBe("rotated");

        const held = await heldOnThisBrowser();
        expect(held?.akVersion).toBe(2);
        expect(currentKey().akVersion).toBe(2);
        expect(
            account.samePublicKeys(await account.accountPublicKeys(held!.accountKey), {
                signPublicKey: bytes(currentKey().signPublicKey),
                hpkePublicKey: bytes(currentKey().hpkePublicKey)
            })
        ).toBe(true);
        expect(appended).toEqual([{ userId, akVersion: 2 }]);
        expect(db.rotations.size).toBe(0);
        expect((await rotationClient.rotationStatus())?.requested).toBe(false);

        // The new generation opens the old one: past history keys stay readable.
        const previous = await client.previousAccountKeys(userId, held!);
        expect(previous.map((g) => g.akVersion)).toEqual([1]);
        expect(previous[0]!.accountKey).toEqual(first);
        // The next slot is gone once the lock holds the new key.
        expect(
            await deviceLock.openDeviceLock(client.deviceStore(), client.nextGenerationSlot(userId))
        ).toBeNull();
    });

    it("hands a start the server wants confirmed back to the screen, and resumes once it is", async () => {
        await accountOnFirstKey();
        stepUpOwed = true;
        expect(await rotationClient.rotateAccountKey()).toBe("step-up");
        expect(currentKey().akVersion).toBe(1);
        expect(db.rotations.size).toBe(0);
        expect((await heldOnThisBrowser())?.akVersion).toBe(1);

        stepUpOwed = false;
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(currentKey().akVersion).toBe(2);
    });

    it("lets the old generation open nothing of the new one", async () => {
        const first = await accountOnFirstKey();
        await rotationClient.rotateAccountKey();
        const archived = db.generations.get(`${userId}/1`)!;
        // What the server keeps is generation 1 sealed under 2: generation 1 does not open it.
        await expect(
            generations.openPreviousGeneration(
                first,
                archived.sealedUnderNext as Uint8Array,
                userId,
                1
            )
        ).rejects.toBeInstanceOf(locks.LockOpenError);
        // And history keys from now on are sealed to generation 2's public key, which generation 1 does not derive.
        const firstKeys = await account.accountPublicKeys(first);
        expect(text(firstKeys.hpkePublicKey)).not.toBe(currentKey().hpkePublicKey);
    });

    it("walks a chain of rotations back to the first generation", async () => {
        const first = await accountOnFirstKey();
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        const held = await heldOnThisBrowser();
        expect(held?.akVersion).toBe(3);
        const previous = await client.previousAccountKeys(userId, held!);
        expect(previous.map((g) => g.akVersion)).toEqual([2, 1]);
        expect(previous[1]!.accountKey).toEqual(first);
        // The HPKE pairs the MLS device opens history keys with include every older generation.
        const hpke = await client.deviceAccountHpke();
        expect(hpke?.previousPrivateKeys).toHaveLength(2);
    });

    it("stops the walk at a generation the server lists with other keys", async () => {
        await accountOnFirstKey();
        await rotationClient.rotateAccountKey();
        const held = (await heldOnThisBrowser())!;
        const served = (await client.servedGenerations())!.account.map((g) => ({
            ...g,
            signPublicKey: text(new Uint8Array(32).fill(9))
        }));
        expect(await client.previousAccountKeys(userId, held, served)).toEqual([]);
    });

    it("tells a rotation on another browser from a substituted key", async () => {
        await accountOnFirstKey();
        // Another browser of the account kept generation 1.
        const other = (await heldOnThisBrowser())!;
        await rotationClient.rotateAccountKey();
        await deviceLock.createDeviceLock(client.deviceStore(), userId, other.accountKey, 1);
        expect((await client.ownKeyAlarm())?.foreign).toEqual([]);
        // A key the server logs past generation 2 that nobody signed over to is still raised.
        await keyLogFake.append({
            userId,
            akVersion: 3,
            ...(await account.accountPublicKeys(account.generateAccountKey()))
        });
        expect((await client.ownKeyAlarm())?.foreign.map((entry) => entry.akVersion)).toEqual([3]);
    });

    it("takes no Ed25519-only hand-over from a generation this browser saw published hybrid", async () => {
        await accountOnFirstKey();
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        const other = (await heldOnThisBrowser())!;
        const record = await client.deviceStore().read(userId);
        expect(record?.published).toBe("hybrid");
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        // Signed with the Ed25519 half alone, as a forger who broke only that could.
        const archived = db.generations.get(`${userId}/2`)!;
        const statement = generations.rotationStatement({
            userId,
            fromVersion: 2,
            toVersion: 3,
            next: {
                signPublicKey: bytes(currentKey().signPublicKey),
                hpkePublicKey: bytes(currentKey().hpkePublicKey)
            }
        });
        archived.handoverSignature = new Uint8Array(
            await crypto.subtle.sign(
                { name: "Ed25519" },
                (await account.accountSigningKeyPair(other.accountKey)).privateKey,
                new Uint8Array(statement)
            )
        );
        // The server also claims generation 2 was never hybrid: this browser's own note decides.
        archived.signPublicKey = (await account.accountPublicKeys(other.accountKey)).signPublicKey;
        await deviceLock.createDeviceLock(
            client.deviceStore(),
            userId,
            other.accountKey,
            2,
            "hybrid"
        );
        expect((await client.ownKeyAlarm())?.foreign.map((entry) => entry.akVersion)).toEqual([3]);
        // The same bytes under a generation known to be Ed25519-only would have been accepted.
        await deviceLock.createDeviceLock(
            client.deviceStore(),
            userId,
            other.accountKey,
            2,
            "ed25519"
        );
        expect((await client.ownKeyAlarm())?.foreign).toEqual([]);
    });

    it("follows rotations signed over from a hybrid generation this browser was left on", async () => {
        await accountOnFirstKey();
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        // Another browser of the account kept generation 2, published with the hybrid signing key.
        const other = (await heldOnThisBrowser())!;
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(currentKey().akVersion).toBe(4);
        await deviceLock.createDeviceLock(client.deviceStore(), userId, other.accountKey, 2);
        expect((await client.ownKeyAlarm())?.foreign).toEqual([]);
    });
});

describe("the password lock", () => {
    it("is asked for, sealed for the new key beside the rotation, and moved in only with the commit", async () => {
        await accountOnFirstKey({ password: true });
        expect(await rotationClient.rotateAccountKey()).toBe("password-needed");
        expect(currentKey().akVersion).toBe(1);

        expect(await rotationClient.rotateAccountKey({ password: "correct horse" })).toBe(
            "rotated"
        );
        const lock = db.locks.get(`${userId}/password/password`)!;
        expect(lock.akVersion).toBe(2);
        // The password opens generation 2 now.
        const opened = await passwordLock.openWithPassword(
            lock.envelope as Uint8Array,
            await locks.importLockSecret(passwordSecret),
            userId,
            2
        );
        expect(opened).toEqual((await heldOnThisBrowser())!.accountKey);
    });

    it("refuses a wrong password and leaves the account on its current key", async () => {
        await accountOnFirstKey({ password: true });
        wrongPassword = true;
        expect(await rotationClient.rotateAccountKey({ password: "wrong" })).toBe("wrong-password");
        expect(currentKey().akVersion).toBe(1);
        expect((await heldOnThisBrowser())?.akVersion).toBe(1);
        expect(db.locks.get(`${userId}/password/password`)?.akVersion).toBe(1);
    });

    it("is refused by the server for a commit without it", async () => {
        await accountOnFirstKey({ password: true });
        const next = account.generateAccountKey();
        const nextKeys = await account.accountPublicKeys(next);
        const current = (await heldOnThisBrowser())!;
        const statement = generations.rotationStatement({
            userId,
            fromVersion: 1,
            toVersion: 2,
            next: nextKeys
        });
        const signWith = async (key: Uint8Array) =>
            new Uint8Array(
                await crypto.subtle.sign(
                    { name: "Ed25519" },
                    (await account.accountSigningKeyPair(key)).privateKey,
                    new Uint8Array(statement)
                )
            );
        expect(
            await rotation.startRotation(userId, {
                fromVersion: 1,
                toVersion: 2,
                ...nextKeys,
                sealedUnderNext: await generations.sealPreviousGeneration(
                    next,
                    current.accountKey,
                    userId,
                    1
                ),
                handoverSignature: await signWith(current.accountKey)
            })
        ).toBe("started");
        expect(
            await rotation.commitRotation(userId, {
                toVersion: 2,
                confirmation: await signWith(next)
            })
        ).toBe("password-needed");
        expect(currentKey().akVersion).toBe(1);
    });
});

describe("what only key holders may do", () => {
    async function proposal(signer: Uint8Array) {
        const next = account.generateAccountKey();
        const nextKeys = await account.accountPublicKeys(next);
        const statement = generations.rotationStatement({
            userId,
            fromVersion: 1,
            toVersion: 2,
            next: nextKeys
        });
        const signWith = async (key: Uint8Array) =>
            new Uint8Array(
                await crypto.subtle.sign(
                    { name: "Ed25519" },
                    (await account.accountSigningKeyPair(key)).privateKey,
                    new Uint8Array(statement)
                )
            );
        return {
            next,
            nextKeys,
            signWith,
            handover: await signWith(signer),
            sealed: await generations.sealPreviousGeneration(next, signer, userId, 1)
        };
    }

    it("refuses a start not signed by the current key (a session without the key)", async () => {
        await accountOnFirstKey();
        const stranger = await proposal(account.generateAccountKey());
        expect(
            await rotation.startRotation(userId, {
                fromVersion: 1,
                toVersion: 2,
                ...stranger.nextKeys,
                sealedUnderNext: stranger.sealed,
                handoverSignature: stranger.handover
            })
        ).toBe("bad-signature");
        expect(db.rotations.size).toBe(0);
    });

    it("refuses a commit not signed by the proposed key, and a start that skips a version", async () => {
        const first = await accountOnFirstKey();
        const made = await proposal(first);
        expect(
            await rotation.startRotation(userId, {
                fromVersion: 1,
                toVersion: 3,
                ...made.nextKeys,
                sealedUnderNext: made.sealed,
                handoverSignature: made.handover
            })
        ).toBe("stale");
        expect(
            await rotation.startRotation(userId, {
                fromVersion: 1,
                toVersion: 2,
                ...made.nextKeys,
                sealedUnderNext: made.sealed,
                handoverSignature: made.handover
            })
        ).toBe("started");
        expect(
            await rotation.commitRotation(userId, {
                toVersion: 2,
                confirmation: await made.signWith(first)
            })
        ).toBe("bad-signature");
        expect(currentKey().akVersion).toBe(1);
        expect(
            await rotation.commitRotation(userId, {
                toVersion: 2,
                confirmation: await made.signWith(made.next)
            })
        ).toBe("committed");
        expect(currentKey().akVersion).toBe(2);
    });

    it("lets a later start replace an abandoned one, whose commit is then refused", async () => {
        const first = await accountOnFirstKey();
        const abandoned = await proposal(first);
        await rotation.startRotation(userId, {
            fromVersion: 1,
            toVersion: 2,
            ...abandoned.nextKeys,
            sealedUnderNext: abandoned.sealed,
            handoverSignature: abandoned.handover
        });
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(
            await rotation.commitRotation(userId, {
                toVersion: 2,
                confirmation: await abandoned.signWith(abandoned.next)
            })
        ).toBe("committed");
        // "committed" here only says the account is on version 2 - with the browser's key, not the abandoned one.
        expect(currentKey().signPublicKey).not.toBe(text(abandoned.nextKeys.signPublicKey));
    });
});

describe("an interrupted rotation", () => {
    it("resumes with the same next key after a stop between start and commit", async () => {
        await accountOnFirstKey({ password: true });
        // The first try stops after the start (wrong password, as a crash would after the start).
        wrongPassword = true;
        expect(await rotationClient.rotateAccountKey({ password: "typo" })).toBe("wrong-password");
        const kept = await deviceLock.openDeviceLock(
            client.deviceStore(),
            client.nextGenerationSlot(userId)
        );
        expect(kept?.akVersion).toBe(2);
        const proposed = text(db.rotations.get(userId)!.signPublicKey as Uint8Array);
        expect(
            text(
                account.hybridPublished(await account.accountPublicKeys(kept!.accountKey))
                    .signPublicKey
            )
        ).toBe(proposed);
        // The account still works on generation 1 meanwhile.
        expect((await heldOnThisBrowser())?.akVersion).toBe(1);

        wrongPassword = false;
        expect(await rotationClient.rotateAccountKey({ password: "correct horse" })).toBe(
            "rotated"
        );
        expect(currentKey().signPublicKey).toBe(proposed);
    });

    it("migrates an Ed25519-only account to the hybrid signing key on its next rotation, and rotates again from it", async () => {
        await accountOnFirstKey();
        // Generation 1 is the old Ed25519-only record: 32 bytes, signed for with a plain Ed25519 handover.
        expect(bytes(currentKey().signPublicKey)).toHaveLength(32);
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(bytes(currentKey().signPublicKey)).toHaveLength(1984);
        // From a hybrid key the handover and the confirmation must both carry both signatures.
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        expect(currentKey().akVersion).toBe(3);
        expect(bytes(currentKey().signPublicKey)).toHaveLength(1984);
        expect((await heldOnThisBrowser())?.akVersion).toBe(3);
    });

    it("refuses a handover from a hybrid key signed with the Ed25519 half alone", async () => {
        await accountOnFirstKey();
        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        const held = (await heldOnThisBrowser())!;
        const next = account.generateAccountKey();
        const nextKeys = account.hybridPublished(await account.accountPublicKeys(next));
        const statement = generations.rotationStatement({
            userId,
            fromVersion: 2,
            toVersion: 3,
            next: nextKeys
        });
        const edOnly = new Uint8Array(
            await crypto.subtle.sign(
                { name: "Ed25519" },
                (await account.accountSigningKeyPair(held.accountKey)).privateKey,
                new Uint8Array(statement)
            )
        );
        expect(
            await rotation.startRotation(userId, {
                fromVersion: 2,
                toVersion: 3,
                ...nextKeys,
                sealedUnderNext: await generations.sealPreviousGeneration(
                    next,
                    held.accountKey,
                    userId,
                    2
                ),
                handoverSignature: edOnly
            })
        ).toBe("bad-signature");
    });

    it("finishes on this browser after a commit whose answer was lost", async () => {
        await accountOnFirstKey();
        loseAnswerOf = "rotate-commit";
        expect(await rotationClient.rotateAccountKey()).toBe("failed");
        // The server committed; this browser's lock still holds generation 1.
        expect(currentKey().akVersion).toBe(2);
        expect((await heldOnThisBrowser())?.akVersion).toBe(1);
        loseAnswerOf = null;
        // The next reach for the key promotes the kept generation 2.
        expect(await rotationClient.finishOnThisBrowser()).toBe(true);
        expect((await heldOnThisBrowser())?.akVersion).toBe(2);
        expect(await client.deviceAccountHpke()).not.toBeNull();
    });

    it("answers a repeated commit as committed", async () => {
        const first = await accountOnFirstKey();
        await rotationClient.rotateAccountKey();
        expect(
            await rotation.commitRotation(userId, {
                toVersion: 2,
                confirmation: new Uint8Array(64)
            })
        ).toBe("committed");
        expect(
            await rotation.commitRotation(userId, {
                toVersion: 3,
                confirmation: new Uint8Array(64)
            })
        ).toBe("no-rotation");
        expect(first.length).toBe(32);
    });
});

describe("the Drive key", () => {
    it("moves to a new generation sealed under the new account key, keeping the root key and the old Drive key reachable", async () => {
        await accountOnFirstKey();
        expect(await driveClient.setUpDriveKey()).toBe("created");
        const before = (await driveClient.openDriveKeys())!;
        const oldDriveKey = new Uint8Array(before.driveKey);
        const root = new Uint8Array(before.rootKey);

        expect(await rotationClient.rotateAccountKey()).toBe("rotated");
        const state = (await driveClient.driveState())!;
        expect(state.key?.dkVersion).toBe(2);
        expect(state.key?.akVersion).toBe(2);
        const after = (await driveClient.openDriveKeys(state))!;
        expect(after.driveKey).not.toEqual(oldDriveKey);
        expect(after.rootKey).toEqual(root);
        const previous = await driveClient.previousDriveKeys(after, 2);
        expect(previous.map((g) => g.dkVersion)).toEqual([1]);
        expect(previous[0]!.driveKey).toEqual(oldDriveKey);
        expect(previous[0]!.rootKey).toEqual(root);
        expect(previous[0]!.signPublicKey).toEqual(
            (await driveKeys.drivePublicKeys(oldDriveKey)).signPublicKey
        );
        // The carried-over root was proved by the replaced generation's signature and signed by the new key.
        const signed = (await driveClient.driveState())!.key!;
        expect(signed.rootSignature).toEqual(expect.any(String));
    });

    it("refuses a rotation that would leave the Drive key behind", async () => {
        const first = await accountOnFirstKey();
        await driveClient.setUpDriveKey();
        const next = account.generateAccountKey();
        const nextKeys = await account.accountPublicKeys(next);
        const statement = generations.rotationStatement({
            userId,
            fromVersion: 1,
            toVersion: 2,
            next: nextKeys
        });
        const handover = new Uint8Array(
            await crypto.subtle.sign(
                { name: "Ed25519" },
                (await account.accountSigningKeyPair(first)).privateKey,
                new Uint8Array(statement)
            )
        );
        expect(
            await rotation.startRotation(userId, {
                fromVersion: 1,
                toVersion: 2,
                ...nextKeys,
                sealedUnderNext: await generations.sealPreviousGeneration(next, first, userId, 1),
                handoverSignature: handover
            })
        ).toBe("drive-stale");
    });
});

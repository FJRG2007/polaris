/**
 * The browser's account-key steps after a sign-in, against a fake of
 * `/api/e2ee/keys` that behaves like the real route (one key per account,
 * locks only for the current version) and the real IndexedDB store code.
 *
 * Pinned: an account with no key gets exactly one, even with two sign-ins at
 * once; the passkey PRF lock opens or is sealed; the password lock is re-sealed
 * after a reset; and no key the server swapped, nor a stale device copy, is
 * ever kept or spread under another lock. `/api/e2ee/key-log` is a real tree
 * (`support/fake-key-log.ts`): a QR hand-over the log contradicts is refused,
 * a key logged for this account that it never made raises the own-key alarm,
 * and a forked, rewound or re-keyed log is refused - a new log key is
 * followed only through hand-overs the old one signed, or, after a reset,
 * once the user trusted exactly that key and the log still extends the head.
 */

import "fake-indexeddb/auto";
import * as locks from "@polaris/chat-crypto/locks";
import { FakeKeyLog } from "./support/fake-key-log";
import * as qr from "@polaris/chat-crypto/qr-approval";
import * as account from "@polaris/chat-crypto/account-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as passkeyLock from "@polaris/chat-crypto/passkey-lock";

/** The password lock key the (stubbed) OPAQUE exchange yields: the current one. */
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

// The worker runs the same four steps; vitest has no Worker, so they run here.
vi.mock("@/lib/chat/e2ee/password-worker-client", () => import("@polaris/chat-crypto/password-lock"));

const client = await import("../../../src/lib/chat/e2ee/account-key-client");
const keyLogClient = await import("../../../src/lib/chat/e2ee/key-log-client");

interface Server {
    userId: string;
    key: { akVersion: number; signPublicKey: string; hpkePublicKey: string } | null;
    passkeyLocks: Map<string, { akVersion: number; envelope: string }>;
    passwordLock: { akVersion: number; envelope: string } | null;
    adopted: boolean;
    ops: string[];
}

let server: Server;
let counter = 0;

function text(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}

function reply(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function route(body: Record<string, unknown>): Response {
    server.ops.push(body.op as string);
    switch (body.op) {
        case "state":
            return reply({
                userId: server.userId,
                adopted: server.adopted,
                accountKey: server.key && {
                    ...server.key,
                    hasPasswordLock: server.passwordLock !== null,
                    passkeyLocks: [...server.passkeyLocks].map(([lockId, lock]) => ({ lockId, ...lock }))
                }
            });
        case "create-account-key":
            if (server.key) return reply({ error: "exists" }, 409);
            server.key = {
                akVersion: body.akVersion as number,
                signPublicKey: body.signPublicKey as string,
                hpkePublicKey: body.hpkePublicKey as string
            };
            return reply({ created: true });
        case "put-passkey-lock":
            if (server.key?.akVersion !== body.akVersion) return reply({ error: "stale" }, 409);
            server.passkeyLocks.set(body.lockId as string, {
                akVersion: body.akVersion as number,
                envelope: body.envelope as string
            });
            return reply({ stored: true });
        case "unlock-start":
            return reply({ loginId: "l", loginResponse: "x", userId: server.userId });
        case "unlock-finish": {
            const lock = body.passwordLock as { akVersion: number; envelope: string } | undefined;
            if (lock && server.key?.akVersion === lock.akVersion) server.passwordLock = lock;
            return reply({ passwordLock: server.passwordLock });
        }
    }
    return reply({ error: "invalid" }, 400);
}

async function publish(accountKey: Uint8Array): Promise<void> {
    const keys = await account.accountPublicKeys(accountKey);
    server.key = { akVersion: 1, signPublicKey: text(keys.signPublicKey), hpkePublicKey: text(keys.hpkePublicKey) };
}

async function onDevice(): Promise<Uint8Array | null> {
    const held = await deviceLock.openDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId);
    return held?.accountKey ?? null;
}

async function publishedKeyBytes(): Promise<string> {
    return server.key!.signPublicKey;
}

async function signKeyOf(accountKey: Uint8Array): Promise<string> {
    return text((await account.accountPublicKeys(accountKey)).signPublicKey);
}

const CREDENTIAL = "Y3JlZGVudGlhbC1pZC1vbmUtMTIzNDU2";
const prf = () => new Uint8Array(32).fill(0x42);

let keyLogFake: FakeKeyLog;

/** `/api/e2ee/key-log`: the published key is logged on first ask (as `ensureLogged` does), then the fake log answers. */
async function keyLogAnswer(body: { op: string; userIds?: string[]; since?: number }): Promise<Response> {
    const key = server.key;
    if (key && !keyLogFake.entries.some((e) => e.userId === server.userId && e.akVersion === key.akVersion))
        await keyLogFake.append({
            userId: server.userId,
            akVersion: key.akVersion,
            signPublicKey: new Uint8Array(Buffer.from(key.signPublicKey, "base64url")),
            hpkePublicKey: new Uint8Array(Buffer.from(key.hpkePublicKey, "base64url"))
        });
    return reply(await keyLogFake.answer(server.userId, body));
}

/** The other person in the conversation, as `/api/e2ee/mls` `account-keys` serves them; null when they have no key. */
let peer: { userId: string; akVersion: number; signPublicKey: string; hpkePublicKey: string } | null = null;
/** A status a route answers instead, to stand in for a switched-off feature, an old app or a failure. */
let refusing: { keys?: number; mls?: number; keyLog?: number } = {};

/** Every route the client calls: the key log, the peers' keys, and the account key endpoint (`route`). */
async function respond(url: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(init.body as string);
    const where = String(url).includes("/api/e2ee/key-log") ? "keyLog" : String(url).includes("/api/e2ee/mls") ? "mls" : "keys";
    const refused = refusing[where];
    if (refused) return reply({ error: "refused" }, refused);
    if (where === "keyLog") return keyLogAnswer(body);
    if (where === "mls") return reply({ accountKeys: peer && (body.userIds as string[]).includes(peer.userId) ? [peer] : [] });
    return route(body);
}

/** A key this account never made, logged for it at `akVersion`. */
async function logForged(akVersion: number): Promise<void> {
    await keyLogFake.append({ userId: server.userId, akVersion, ...(await account.accountPublicKeys(account.generateAccountKey())) });
}

beforeEach(async () => {
    keyLogFake = await FakeKeyLog.create();
    counter++;
    passwordSecret = new Uint8Array(32).fill(3);
    server = {
        userId: `0190a1b2-0000-7000-8000-${String(counter).padStart(12, "0")}`,
        key: null,
        passkeyLocks: new Map(),
        passwordLock: null,
        adopted: true,
        ops: []
    };
    peer = null;
    refusing = {};
    vi.stubGlobal("fetch", respond);
});

describe("an account with no key", () => {
    it("gets one on its first passkey sign-in: published, kept here, and sealed under the passkey", async () => {
        const output = prf();
        expect(await client.settleAfterPasskey(CREDENTIAL, output)).toBe(true);
        expect(output.every((byte) => byte === 0)).toBe(true);
        const kept = (await onDevice())!;
        expect(await signKeyOf(kept)).toBe(await publishedKeyBytes());
        const lock = server.passkeyLocks.get(CREDENTIAL)!;
        const opened = await passkeyLock.openWithPasskey(
            new Uint8Array(Buffer.from(lock.envelope, "base64url")),
            prf(),
            server.userId,
            CREDENTIAL,
            1
        );
        expect(Array.from(opened)).toEqual(Array.from(kept));
    });

    it("gets exactly one with two sign-ins at once, and every lock opens to that one", async () => {
        const results = await Promise.all([
            client.settleAfterPasskey(CREDENTIAL, prf()),
            client.settleAfterPasskey("b3RoZXItY3JlZGVudGlhbC1pZC0xMjM0", prf())
        ]);
        expect(server.ops.filter((op) => op === "create-account-key")).toHaveLength(2);
        expect(results.filter(Boolean).length).toBeGreaterThanOrEqual(1);
        for (const [lockId, lock] of server.passkeyLocks) {
            const opened = await passkeyLock.openWithPasskey(
                new Uint8Array(Buffer.from(lock.envelope, "base64url")),
                prf(),
                server.userId,
                lockId,
                1
            );
            expect(await signKeyOf(opened)).toBe(await publishedKeyBytes());
        }
    });

    it("gets one on a password sign-in, sealed under the password lock through the unlock", async () => {
        expect(await client.settleAfterPassword("pw", null)).toBe(true);
        expect(server.ops).toContain("unlock-finish");
        const opened = await locks.openAccountKey(
            new Uint8Array(Buffer.from(server.passwordLock!.envelope, "base64url")),
            await locks.importLockSecret(passwordSecret),
            { userId: server.userId, kind: "password", lockId: "password", akVersion: 1 }
        );
        expect(await signKeyOf(opened)).toBe(await publishedKeyBytes());
    });

    it("keeps a first key whose publish landed after its page was gone (BUG-0141)", async () => {
        // The server stores the key, but the page navigated away before the answer came back.
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const body = JSON.parse(init.body as string);
            if (body.op !== "create-account-key") return respond(url, init);
            route(body);
            throw new TypeError("Failed to fetch");
        });
        expect(await client.settleAfterPassword("pw", null)).toBe(false);
        expect(server.key).not.toBeNull();
        expect(await onDevice()).toBeNull();

        // The next page: this browser still holds the published key, and promotes it.
        vi.stubGlobal("fetch", respond);
        const hpke = (await client.deviceAccountHpke())!;
        expect(text(hpke.hpkePublicKey)).toBe(server.key!.hpkePublicKey);
        expect(await signKeyOf((await onDevice())!)).toBe(await publishedKeyBytes());
        const slot = await deviceLock.openDeviceLock(deviceLock.indexedDbDeviceLockStore(), client.firstKeySlot(server.userId));
        expect(slot).toBeNull();
    });

    it("drops the waiting first key when another sign-in published first", async () => {
        const other = account.generateAccountKey();
        const racing = route;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const body = JSON.parse(init.body as string);
            if (body.op === "create-account-key" && !server.key) await publish(other);
            return String(url).includes("/api/e2ee/keys") ? racing(body) : respond(url, init);
        });
        expect(await client.setUpAccountKey()).toBe(true);
        const slot = await deviceLock.openDeviceLock(deviceLock.indexedDbDeviceLockStore(), client.firstKeySlot(server.userId));
        expect(slot).toBeNull();
        expect(await onDevice()).toBeNull();
    });

    it("is left alone by a password sign-in on an account not moved to OPAQUE yet", async () => {
        server.adopted = false;
        expect(await client.settleAfterPassword("pw", null)).toBe(false);
        expect(server.key).toBeNull();
    });
});

describe("the passkey PRF lock", () => {
    it("opens AK on a later sign-in and keeps it on this device, writing nothing", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        const envelope = await passkeyLock.sealWithPasskey(ak, prf(), server.userId, CREDENTIAL, 1);
        server.passkeyLocks.set(CREDENTIAL, { akVersion: 1, envelope: text(envelope) });
        expect(await client.settleAfterPasskey(CREDENTIAL, prf())).toBe(true);
        expect(Array.from((await onDevice())!)).toEqual(Array.from(ak));
        expect(server.ops).toEqual(["state"]);
    });

    it("refuses an envelope the server swapped for a key of its own", async () => {
        await publish(account.generateAccountKey());
        const forged = account.generateAccountKey();
        const envelope = await passkeyLock.sealWithPasskey(forged, prf(), server.userId, CREDENTIAL, 1);
        server.passkeyLocks.set(CREDENTIAL, { akVersion: 1, envelope: text(envelope) });
        expect(await client.settleAfterPasskey(CREDENTIAL, prf())).toBe(false);
        expect(await onDevice()).toBeNull();
    });

    it("is added for a new passkey from the key this device holds", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, ak, 1);
        expect(await client.settleAfterPasskey(CREDENTIAL, prf())).toBe(true);
        expect(server.passkeyLocks.has(CREDENTIAL)).toBe(true);
    });

    it("is never sealed from a stale device copy", async () => {
        await publish(account.generateAccountKey());
        const stale = account.generateAccountKey();
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, stale, 1);
        expect(await client.settleAfterPasskey(CREDENTIAL, prf())).toBe(false);
        expect(server.passkeyLocks.size).toBe(0);
    });
});

describe("the password lock after a reset", () => {
    it("is re-sealed under the new password from the key this device holds", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        const old = await locks.sealAccountKey(ak, await locks.importLockSecret(new Uint8Array(32).fill(1)), {
            userId: server.userId,
            kind: "password",
            lockId: "password",
            akVersion: 1
        });
        server.passwordLock = { akVersion: 1, envelope: text(old) };
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, ak, 1);
        // The new password's lock key no longer opens the old envelope.
        const lockKey = await locks.importLockSecret(passwordSecret);
        expect(
            await client.settleAfterPassword("new", { lockKey, userId: server.userId, lock: server.passwordLock })
        ).toBe(true);
        const opened = await locks.openAccountKey(
            new Uint8Array(Buffer.from(server.passwordLock!.envelope, "base64url")),
            lockKey,
            { userId: server.userId, kind: "password", lockId: "password", akVersion: 1 }
        );
        expect(Array.from(opened)).toEqual(Array.from(ak));
    });

    it("opens a current envelope and writes nothing", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        const lockKey = await locks.importLockSecret(passwordSecret);
        const envelope = await locks.sealAccountKey(ak, lockKey, {
            userId: server.userId,
            kind: "password",
            lockId: "password",
            akVersion: 1
        });
        server.passwordLock = { akVersion: 1, envelope: text(envelope) };
        expect(await client.settleAfterPassword("pw", { lockKey, userId: server.userId, lock: server.passwordLock })).toBe(
            true
        );
        expect(server.ops).toEqual(["state"]);
        expect(Array.from((await onDevice())!)).toEqual(Array.from(ak));
    });

    it("waits for a later sign-in when this device holds no key to re-seal", async () => {
        await publish(account.generateAccountKey());
        const lockKey = await locks.importLockSecret(passwordSecret);
        expect(await client.settleAfterPassword("pw", { lockKey, userId: server.userId, lock: null })).toBe(false);
        expect(server.passwordLock).toBeNull();
    });
});

describe("the QR approval, both browsers", () => {
    it("seals from the approver's device key and opens on the new browser after the published-key check", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, ak, 1);
        const { offer, text: offerText } = await client.createKeyOffer();
        const link = await client.offerLink("https://polaris.example.com/account/scan?code=ABCD2345", "ABCD2345", offer);
        const transfer = await client.sealForScannedCode({
            approverDeviceId: "33333333-3333-4333-8333-333333333333",
            flowId: "ABCD2345",
            keyOffer: offerText,
            fragment: new URL(link).hash
        });
        expect(transfer).not.toBeNull();
        await deviceLock.forgetDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId);
        expect(await client.acceptKeyDelivery(offer, { userId: server.userId, flowId: "ABCD2345", transfer: transfer! })).toBe(
            true
        );
        expect(Array.from((await onDevice())!)).toEqual(Array.from(ak));
    });

    it("seals nothing on an approver that holds no key or a stale one", async () => {
        await publish(account.generateAccountKey());
        const { offer, text: offerText } = await client.createKeyOffer();
        const fragment = await qr.offerFragment("ABCD2345", offer);
        const input = { approverDeviceId: "33333333-3333-4333-8333-333333333333", flowId: "ABCD2345", keyOffer: offerText, fragment };
        expect(await client.sealForScannedCode(input)).toBeNull();
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, account.generateAccountKey(), 1);
        expect(await client.sealForScannedCode(input)).toBeNull();
    });

    it("keeps nothing when the published key is not the one delivered", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, ak, 1);
        const { offer, text: offerText } = await client.createKeyOffer();
        const transfer = await client.sealForScannedCode({
            approverDeviceId: "33333333-3333-4333-8333-333333333333",
            flowId: "ABCD2345",
            keyOffer: offerText,
            fragment: await qr.offerFragment("ABCD2345", offer)
        });
        await deviceLock.forgetDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId);
        await publish(account.generateAccountKey());
        expect(await client.acceptKeyDelivery(offer, { userId: server.userId, flowId: "ABCD2345", transfer: transfer! })).toBe(
            false
        );
        expect(await onDevice()).toBeNull();
    });
});

describe("the key log", () => {
    it("refuses the QR hand-over when the log holds another key for the published version", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await logForged(1);
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, ak, 1);
        const { offer, text: offerText } = await client.createKeyOffer();
        const transfer = await client.sealForScannedCode({
            approverDeviceId: "33333333-3333-4333-8333-333333333333",
            flowId: "ABCD2345",
            keyOffer: offerText,
            fragment: await qr.offerFragment("ABCD2345", offer)
        });
        expect(transfer).not.toBeNull();
        await deviceLock.forgetDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId);
        expect(await client.acceptKeyDelivery(offer, { userId: server.userId, flowId: "ABCD2345", transfer: transfer! })).toBe(
            false
        );
        expect(await onDevice()).toBeNull();
    });

    it("raises no own-key alarm while the log holds only this browser's key, and one for a key it did not make", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await deviceLock.createDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId, ak, 1);
        expect((await client.ownKeyAlarm())?.foreign).toEqual([]);
        await logForged(2);
        const alarm = await client.ownKeyAlarm();
        expect(alarm?.ownId).toBe(server.userId);
        expect(alarm?.foreign.map((e) => e.akVersion)).toEqual([2]);
    });

    describe("a head against the last one seen", () => {
        type Answer = Parameters<typeof keyLogClient.checkAnswer>[0];
        const ask = async (fake: FakeKeyLog, since?: number) =>
            (await fake.answer(server.userId, { op: "own", ...(since === undefined ? {} : { since }) })) as Answer;

        async function seenOf(fake: FakeKeyLog) {
            const first = await keyLogClient.checkAnswer(await ask(fake), null);
            expect(first.kind).toBe("verified");
            return first.seen!;
        }

        it("accepts a log that only grew", async () => {
            await logForged(1);
            const seen = await seenOf(keyLogFake);
            await logForged(2);
            expect((await keyLogClient.checkAnswer(await ask(keyLogFake, seen.treeSize), seen)).kind).toBe("verified");
        });

        it("refuses a fork: the same size under another root", async () => {
            await logForged(1);
            const other = await keyLogFake.fork();
            await logForged(2);
            await other.append({ userId: server.userId, akVersion: 2, ...(await account.accountPublicKeys(account.generateAccountKey())) });
            const seen = await seenOf(keyLogFake);
            expect(await keyLogClient.checkAnswer(await ask(other, seen.treeSize), seen)).toEqual({ kind: "failed", problem: "consistency" });
        });

        it("refuses a smaller head than the one seen", async () => {
            await logForged(1);
            const older = await ask(keyLogFake);
            await logForged(2);
            const seen = await seenOf(keyLogFake);
            expect(await keyLogClient.checkAnswer(older, seen)).toEqual({ kind: "failed", problem: "rollback" });
        });

        it("refuses a head signed by a log key other than the one seen first", async () => {
            await logForged(1);
            const seen = await seenOf(keyLogFake);
            const replaced = await FakeKeyLog.create();
            await replaced.append(keyLogFake.entries[0]!);
            expect(await keyLogClient.checkAnswer(await ask(replaced, seen.treeSize), seen)).toEqual({ kind: "failed", problem: "log-key" });
        });

        it("follows a log key the pinned one signed over, and pins the new key", async () => {
            await logForged(1);
            const seen = await seenOf(keyLogFake);
            await keyLogFake.rotate();
            await keyLogFake.rotate();
            await logForged(2);
            const answer = await ask(keyLogFake, seen.treeSize);
            const checked = await keyLogClient.checkAnswer(answer, seen);
            expect(checked.kind).toBe("verified");
            expect(checked.seen?.logKey).toBe(answer.logKey);
            expect(answer.logKey).not.toBe(seen.logKey);
        });

        it("refuses a hand-over whose signature does not hold", async () => {
            await logForged(1);
            const seen = await seenOf(keyLogFake);
            await keyLogFake.rotate();
            const answer = await ask(keyLogFake, seen.treeSize);
            const forged = { ...answer, handovers: answer.handovers!.map((h) => ({ ...h, signature: text(new Uint8Array(64).fill(7)) })) };
            expect(await keyLogClient.checkAnswer(forged, seen)).toEqual({ kind: "failed", problem: "log-key" });
        });

        it("refuses a signed hand-over over a head the log does not extend", async () => {
            await logForged(1);
            const seen = await seenOf(keyLogFake);
            const other = await keyLogFake.fork();
            await other.append({ userId: server.userId, akVersion: 2, ...(await account.accountPublicKeys(account.generateAccountKey())) });
            await keyLogFake.rotate(true, await other.head());
            await logForged(2);
            expect(await keyLogClient.checkAnswer(await ask(keyLogFake, seen.treeSize), seen)).toEqual({ kind: "failed", problem: "consistency" });
        });

        it("asks before following a reset, and then follows exactly the key trusted", async () => {
            await logForged(1);
            const seen = await seenOf(keyLogFake);
            await keyLogFake.rotate(false);
            const answer = await ask(keyLogFake, seen.treeSize);
            expect(await keyLogClient.checkAnswer(answer, seen)).toEqual({ kind: "failed", problem: "log-reset" });
            expect(await keyLogClient.checkAnswer(answer, seen, seen.logKey)).toEqual({ kind: "failed", problem: "log-reset" });
            expect((await keyLogClient.checkAnswer(answer, seen, answer.logKey)).kind).toBe("verified");
        });

        it("still refuses a trusted reset to a log that does not extend the one seen", async () => {
            await logForged(1);
            const other = await keyLogFake.fork();
            await logForged(2);
            const seen = await seenOf(keyLogFake);
            await other.append({ userId: server.userId, akVersion: 2, ...(await account.accountPublicKeys(account.generateAccountKey())) });
            await other.rotate(false);
            const answer = await ask(other, seen.treeSize);
            expect(await keyLogClient.checkAnswer(answer, seen, answer.logKey)).toEqual({ kind: "failed", problem: "consistency" });
        });
    });

    it("shows a reset until the user trusts that key, then pins it on the next ask", async () => {
        const store = new Map<string, string>();
        vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
        await logForged(1);
        const own = server.userId;
        expect((await keyLogClient.askLog(own, { op: "own" })).kind).toBe("verified");
        const pinned = keyLogClient.readSeen(own)!.logKey;
        await keyLogFake.rotate(false);
        expect(await keyLogClient.askLog(own, { op: "own" })).toEqual({ kind: "failed", problem: "log-reset" });
        expect(keyLogClient.logProblem(own)).toBe("log-reset");
        const shown = keyLogClient.pendingReset(own)!;
        expect(shown).not.toBe(pinned);
        // A key other than the one shown is never trusted.
        keyLogClient.trustLogReset(own, pinned);
        expect(keyLogClient.logProblem(own)).toBe("log-reset");
        keyLogClient.trustLogReset(own, shown);
        expect(keyLogClient.logProblem(own)).toBeNull();
        expect((await keyLogClient.askLog(own, { op: "own" })).kind).toBe("verified");
        expect(keyLogClient.readSeen(own)?.logKey).toBe(shown);
        // The trust was spent on that key: a second reset asks again.
        await keyLogFake.rotate(false);
        expect(await keyLogClient.askLog(own, { op: "own" })).toEqual({ kind: "failed", problem: "log-reset" });
        vi.unstubAllGlobals();
    });
});

describe("a sign-in that owed a second factor (no envelope came with it)", () => {
    async function sealedElsewhere(ak: Uint8Array): Promise<void> {
        const envelope = await locks.sealAccountKey(ak, await locks.importLockSecret(passwordSecret), {
            userId: server.userId,
            kind: "password",
            lockId: "password",
            akVersion: 1
        });
        server.passwordLock = { akVersion: 1, envelope: text(envelope) };
    }

    it("opens AK in a new browser through an unlock that writes nothing", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await sealedElsewhere(ak);
        const before = server.passwordLock;
        expect(await client.settleAfterPassword("pw", null)).toBe(true);
        expect(server.ops).toEqual(["state", "unlock-start", "unlock-finish"]);
        expect(server.passwordLock).toBe(before);
        expect(Array.from((await onDevice())!)).toEqual(Array.from(ak));
    });

    it("creates the first AK and its password lock for an account that never had one", async () => {
        expect(await client.settleAfterPassword("pw", null)).toBe(true);
        expect(server.key).not.toBeNull();
        expect(server.passwordLock).not.toBeNull();
        const held = (await onDevice())!;
        expect(await signKeyOf(held)).toBe(await publishedKeyBytes());
    });

    it("never replaces a lock it cannot open (wrong password, or reset elsewhere) when this browser holds no key", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await sealedElsewhere(ak);
        const before = server.passwordLock;
        passwordSecret = new Uint8Array(32).fill(8);
        expect(await client.settleAfterPassword("other", null)).toBe(false);
        expect(server.passwordLock).toBe(before);
        expect(await onDevice()).toBeNull();
    });

    it("refuses an unlock that answers for another account", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        await sealedElsewhere(ak);
        const other = `${server.userId.slice(0, -1)}f`;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const body = JSON.parse(init.body as string);
            if (body.op === "unlock-start") return reply({ loginId: "l", loginResponse: "x", userId: other });
            return respond(url, init);
        });
        expect(await client.settleAfterPassword("pw", null)).toBe(false);
        expect(await onDevice()).toBeNull();
    });

    it("settles from the challenge page with the held password, once", async () => {
        const held = await import("../../../src/lib/chat/e2ee/held-password");
        const signIn = await import("../../../src/lib/chat/e2ee/sign-in-client");
        held.holdForSecondFactor("pw");
        await held.settleAfterSecondFactor();
        // Queued, not awaited: the challenge page moves on before it ends.
        await signIn.backgroundIdle();
        expect(server.key).not.toBeNull();
        expect(server.passwordLock).not.toBeNull();
        const ops = server.ops.length;
        await held.settleAfterSecondFactor();
        await signIn.backgroundIdle();
        expect(server.ops.length).toBe(ops);
    });

    it("keeps the device copy under an app's platform store when one is offered", async () => {
        const sealedWith = new Map<string, string>();
        vi.stubGlobal("polarisDesktop", {
            keyWrap: {
                seal: async (data: string) => {
                    const sealed = Buffer.from(`S${sealedWith.size}`).toString("base64url");
                    sealedWith.set(sealed, data);
                    return sealed;
                },
                open: async (sealed: string) => sealedWith.get(sealed) ?? null
            }
        });
        expect(await client.settleAfterPassword("pw", null)).toBe(true);
        // The first key while it publishes (BUG-0141), then the device lock.
        expect(sealedWith.size).toBe(2);
        // The raw IndexedDB record is the sealed one, not a device lock envelope.
        await expect(deviceLock.openDeviceLock(deviceLock.indexedDbDeviceLockStore(), server.userId)).rejects.toThrow();
        const opened = await deviceLock.openDeviceLock(client.deviceStore(), server.userId);
        expect(await signKeyOf(opened!.accountKey)).toBe(await publishedKeyBytes());
        vi.stubGlobal("polarisDesktop", undefined);
    });
});

describe("the safety number", () => {
    const CHANNEL = "0190a1b2-0000-7000-8000-0000000000c1";
    const PEER = "0190a1b2-0000-7000-8000-0000000000b0";

    async function publishPeer(): Promise<void> {
        const keys = await account.accountPublicKeys(account.generateAccountKey());
        peer = { userId: PEER, akVersion: 1, signPublicKey: text(keys.signPublicKey), hpkePublicKey: text(keys.hpkePublicKey) };
        await keyLogFake.append({ userId: PEER, akVersion: 1, ...keys });
    }

    // BUG-0094: an account that never got a key was told "could not be worked out", and Try again
    // asked the same question again. It is its own state now, with a way to set the key up.
    it("says this account has no key yet instead of failing, and works out once it is set up here", async () => {
        await publishPeer();
        expect(await client.pairSafetyNumber(CHANNEL, PEER)).toEqual({ kind: "own-no-key" });
        expect(await client.setUpAccountKey()).toBe(true);
        expect(server.key).not.toBeNull();
        expect(await onDevice()).not.toBeNull();
        const ready = await client.pairSafetyNumber(CHANNEL, PEER);
        expect(ready.kind).toBe("ready");
        expect(ready.kind === "ready" && /^\d{60}$/.test(ready.digits)).toBe(true);
    });

    it("sets nothing up for an account that already has a key", async () => {
        await publish(account.generateAccountKey());
        const before = server.key;
        expect(await client.setUpAccountKey()).toBe(true);
        expect(server.key).toBe(before);
        expect(server.ops).not.toContain("create-account-key");
    });

    it("tells the other person's missing key apart from a failure", async () => {
        await publish(account.generateAccountKey());
        expect(await client.pairSafetyNumber(CHANNEL, PEER)).toEqual({ kind: "no-key" });
    });

    it("says why it could not be worked out: switched off, an old app, too many asks, or a failure to retry", async () => {
        await publish(account.generateAccountKey());
        await publishPeer();
        const cases: Array<[keyof typeof refusing, number, string]> = [
            ["keyLog", 404, "off"],
            ["mls", 404, "off"],
            ["mls", 426, "update-app"],
            ["mls", 429, "busy"],
            ["keyLog", 503, "failed"],
            ["keys", 500, "failed"]
        ];
        for (const [where, status, reason] of cases) {
            refusing = { [where]: status };
            expect(await client.pairSafetyNumber(CHANNEL, PEER), `${where} ${status}`).toEqual({ kind: "unavailable", reason });
        }
        refusing = {};
        expect((await client.pairSafetyNumber(CHANNEL, PEER)).kind).toBe("ready");
    });
});

describe("an account with no password lock (nothing but one device held the key)", () => {
    it("is given one from a password typed where the key is held, with nothing asked", async () => {
        await client.settleAfterPassword("pw", null);
        server.passwordLock = null;
        await client.backfillPasswordLock("pw");
        expect(server.passwordLock).not.toBeNull();
    });

    it("is given one once the key arrives, from the password typed before it did", async () => {
        const ak = account.generateAccountKey();
        await publish(ak);
        expect(await client.settleAfterPassword("pw", null)).toBe(false);
        expect(server.passwordLock).toBeNull();
        expect(await client.adoptRecoveredKey(server.userId, ak.slice(), 1)).toBe(true);
        await vi.waitFor(() => expect(server.passwordLock).not.toBeNull());
    });
});

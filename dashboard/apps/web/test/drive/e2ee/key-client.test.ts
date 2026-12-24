/**
 * The Drive key, browser half (`lib/drive/e2ee/key-client.ts`), against a fake
 * of `/api/drive/e2ee` that keeps what the real route keeps.
 *
 * Pinned: a Drive key is made only from the account key this browser holds
 * and the account published; it opens again on that browser with the root
 * key; a swapped envelope or public key opens nothing; neither key reaches the
 * server; the root envelope is accepted only with DK's signature, or - for a
 * root stored before that signature - once a signed record under it proves
 * it, and an unsigned root with nothing under it is replaced, never trusted;
 * and a grant is sealed so only that grant's key opens it.
 */

import * as account from "@polaris/chat-crypto/account-key";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    keyState: null as null | { userId: string; accountKey: { akVersion: number } | null },
    held: null as null | { accountKey: Uint8Array; akVersion: number },
    published: true,
    stored: null as null | Record<string, unknown>,
    nodes: [] as Array<Record<string, unknown>>,
    generations: [] as Array<Record<string, unknown>>,
    bodies: [] as string[]
}));

vi.mock("@polaris/chat-crypto/device-lock", () => ({
    openDeviceLock: async () => (state.held ? { accountKey: state.held.accountKey.slice(), akVersion: state.held.akVersion } : null)
}));

vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    keyState: async () => state.keyState,
    deviceStore: () => ({}),
    publishedKeyVerifier: () => ({ verify: async () => state.published }),
    servedGenerations: async () => ({ account: [], drive: state.generations })
}));

const client = await import("@/lib/drive/e2ee/key-client");

const USER = "user-alice";

function respond(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
    const accountKey = account.generateAccountKey();
    state.keyState = { userId: USER, accountKey: { akVersion: 1 } };
    state.held = { accountKey, akVersion: 1 };
    state.published = true;
    state.stored = null;
    state.nodes = [];
    state.generations = [];
    state.bodies = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const text = String(init.body);
        state.bodies.push(text);
        const body = JSON.parse(text) as { op: string } & Record<string, unknown>;
        if (body.op === "state")
            return respond(200, { userId: USER, served: "on", state: "off", padding: true, hasRecoveryKit: true, akVersion: state.held?.akVersion ?? 1, items: {}, key: state.stored });
        if (body.op === "create-drive-key") {
            if (state.stored) return respond(409, { error: "exists" });
            const { op: _op, ...key } = body;
            state.stored = { rootSignature: null, ...key };
            return respond(200, { created: true });
        }
        if (body.op === "nodes") return respond(200, { nodes: state.nodes, next: null });
        if (body.op === "sign-root") {
            if (!state.stored || state.stored.rootSignature) return respond(409, { error: "stale" });
            state.stored = { ...state.stored, rootSignature: body.rootSignature };
            return respond(200, { signed: true });
        }
        if (body.op === "replace-root") {
            if (!state.stored || state.stored.rootSignature || state.nodes.length > 0) return respond(409, { error: "stale" });
            state.stored = { ...state.stored, rootEnvelope: body.rootEnvelope, rootSignature: body.rootSignature };
            return respond(200, { replaced: true });
        }
        if (body.op === "approve-grant") return respond(200, { approved: true });
        return respond(404, { error: "Not found" });
    });
});

describe("setting up the Drive key", () => {
    it("creates it once from the held account key, and opens it again with the root key", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        expect(await client.setUpDriveKey()).toBe("exists");
        const opened = await client.openDriveKeys();
        expect(opened?.userId).toBe(USER);
        expect(opened?.driveKey.length).toBe(32);
        expect(opened?.rootKey.length).toBe(32);
        // Neither key, nor the account key, is in anything sent.
        const sent = state.bodies.join("\n");
        for (const secret of [opened!.driveKey, opened!.rootKey, state.held!.accountKey]) expect(sent).not.toContain(Buffer.from(secret).toString("base64url"));
    });

    it("makes nothing without a held, published account key", async () => {
        state.held = null;
        expect(await client.setUpDriveKey()).toBe("no-account-key");
        state.held = { accountKey: account.generateAccountKey(), akVersion: 1 };
        state.published = false;
        expect(await client.setUpDriveKey()).toBe("no-account-key");
        expect(state.stored).toBeNull();
    });

    it("refuses a Drive key whose published halves are not the ones its envelope opens to", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        const other = await driveKeys.drivePublicKeys(driveKeys.generateDriveKey());
        state.stored = { ...state.stored, signPublicKey: Buffer.from(other.signPublicKey).toString("base64url") };
        expect(await client.openDriveKeys()).toBeNull();
    });

    it("opens the same Drive key on another device of the account, once that device holds the account key", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        const first = await client.openDriveKeys();
        // Another browser: nothing of the first one's memory, only the account key a handover or the recovery kit gave it.
        const accountKey = state.held!.accountKey.slice();
        state.held = null;
        expect(await client.openDriveKeys()).toBeNull();
        state.held = { accountKey, akVersion: 1 };
        const second = await client.openDriveKeys();
        expect(second?.userId).toBe(USER);
        expect(b64(second!.driveKey)).toBe(b64(first!.driveKey));
        expect(b64(second!.rootKey)).toBe(b64(first!.rootKey));
        // Opening it there made no second key.
        expect(state.bodies.filter((body) => body.includes('"create-drive-key"'))).toHaveLength(1);
    });

    it("does not open on a browser holding another account key", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        state.held = { accountKey: account.generateAccountKey(), akVersion: 1 };
        expect(await client.openDriveKeys()).toBeNull();
    });
});

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const unb64 = (text: unknown) => new Uint8Array(Buffer.from(String(text), "base64url"));

/** A folder directly under the root, as the owner's device writes it: its key wrapped under the root key, its record signed with DK. */
async function signedFolderUnder(rootKey: Uint8Array, driveKey: Uint8Array): Promise<Record<string, unknown>> {
    const id = "0193b1d2-0000-7000-8000-0000000000f1";
    const wrapped = await driveKeys.wrapFolderKey(rootKey, driveKeys.generateFolderKey(), { nodeId: id, parentId: "root", keyVersion: 1 });
    const { privateKey } = await driveKeys.driveSigningKeyPair(driveKey);
    const signature = await driveKeys.signDriveRecord(privateKey, "folder", client.folderRecord({ id, parentId: "root", keyVersion: 1 }, wrapped));
    const metadata = await driveKeys.sealMetadata(rootKey, id, { name: "Taxes" });
    return { id, parentId: "root", kind: "folder", keyVersion: 1, wrappedKey: b64(wrapped), metadata: b64(metadata), signature: b64(signature), versionId: null, sealedSize: null, updatedAt: new Date().toISOString() };
}

/** The account's DK, opened the way the browser opens it, for a test to write what the owner would. */
async function storedDriveKey(): Promise<Uint8Array> {
    return driveKeys.openDriveKey(state.held!.accountKey, unb64(state.stored!.envelope), { userId: USER, dkVersion: 1, akVersion: 1 });
}

/** A root envelope sealed to the account's published Drive key by somebody who does not hold DK. */
async function rootSealedByOutsider(rootKey: Uint8Array): Promise<string> {
    return b64(await driveKeys.sealFolderKeyTo(unb64(state.stored!.hpkePublicKey), rootKey, "root", { nodeId: "root", recipientId: USER, keyVersion: 1 }));
}

describe("the root envelope", () => {
    it("is signed at creation, and a root without a valid signature for its envelope does not open", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        expect(state.stored!.rootSignature).toEqual(expect.any(String));
        expect(await client.openDriveKeysOrWhy()).toMatchObject({ userId: USER });
        // The envelope changed under the signature.
        const signed = { ...state.stored };
        state.stored = { ...signed, rootEnvelope: await rootSealedByOutsider(driveKeys.generateFolderKey()) };
        expect(await client.openDriveKeysOrWhy()).toBe("unverified");
        // A signature that is not DK's.
        const stranger = await driveKeys.driveSigningKeyPair(driveKeys.generateDriveKey());
        const forged = await driveKeys.signRootEnvelope(stranger.privateKey, { userId: USER, dkVersion: 1 }, unb64(signed.rootEnvelope));
        state.stored = { ...signed, rootSignature: b64(forged) };
        expect(await client.openDriveKeysOrWhy()).toBe("unverified");
        expect(await client.openDriveKeys()).toBeNull();
    });

    it("replaces an unsigned root with nothing under it by a new signed root, never opening the old one", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        const outsiderRoot = driveKeys.generateFolderKey();
        state.stored = { ...state.stored, rootEnvelope: await rootSealedByOutsider(outsiderRoot), rootSignature: null };
        const opened = await client.openDriveKeysOrWhy();
        if (typeof opened === "string") throw new Error(opened);
        expect(Buffer.from(opened.rootKey).equals(Buffer.from(outsiderRoot))).toBe(false);
        expect(state.bodies.some((body) => body.includes('"replace-root"'))).toBe(true);
        expect(state.stored!.rootSignature).toEqual(expect.any(String));
        // Opens again from the stored, signed root, to the same key.
        const again = await client.openDriveKeysOrWhy();
        if (typeof again === "string") throw new Error(again);
        expect(Buffer.from(again.rootKey).equals(Buffer.from(opened.rootKey))).toBe(true);
    });

    it("signs an unsigned root that a signed record under it proves, and refuses one no record proves", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        const first = await client.openDriveKeysOrWhy();
        if (typeof first === "string") throw new Error(first);
        const driveKey = await storedDriveKey();
        state.nodes = [await signedFolderUnder(first.rootKey, driveKey)];
        const genuine = { ...state.stored, rootSignature: null };

        // Another root sealed to the published key: the signed folder's key does not open under it.
        state.stored = { ...genuine, rootEnvelope: await rootSealedByOutsider(driveKeys.generateFolderKey()) };
        expect(await client.openDriveKeysOrWhy()).toBe("unverified");
        expect(state.bodies.some((body) => body.includes('"replace-root"'))).toBe(false);
        expect(state.stored!.rootSignature).toBeNull();

        // The genuine root, unsigned as an older account stores it: proved, then signed.
        state.stored = { ...genuine };
        const proved = await client.openDriveKeysOrWhy();
        if (typeof proved === "string") throw new Error(proved);
        expect(Buffer.from(proved.rootKey).equals(Buffer.from(first.rootKey))).toBe(true);
        expect(
            await driveKeys.verifyRootEnvelope(unb64(state.stored!.signPublicKey), unb64(state.stored!.rootSignature), { userId: USER, dkVersion: 1 }, unb64(state.stored!.rootEnvelope))
        ).toBe(true);
    });

    it("opens after a key rotation: the carried-over root is proved by a record the replaced generation signed, then signed by the new one", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        const first = await client.openDriveKeysOrWhy();
        if (typeof first === "string") throw new Error(first);
        state.nodes = [await signedFolderUnder(first.rootKey, first.driveKey)];
        const before = { ...state.stored! };

        // The rotation as the server commits it: a new generation, the old one listed, the new root unsigned.
        const nextAccountKey = account.generateAccountKey();
        const proposal = await client.nextDriveGeneration(first, 1, nextAccountKey, 2);
        state.generations = [
            {
                dkVersion: 1,
                signPublicKey: before.signPublicKey,
                hpkePublicKey: before.hpkePublicKey,
                rootEnvelope: before.rootEnvelope,
                sealedUnderNext: proposal.sealedUnderNext
            }
        ];
        state.stored = {
            dkVersion: 2,
            akVersion: 2,
            signPublicKey: proposal.signPublicKey,
            hpkePublicKey: proposal.hpkePublicKey,
            envelope: proposal.envelope,
            rootEnvelope: proposal.rootEnvelope,
            rootSignature: null
        };
        state.keyState = { userId: USER, accountKey: { akVersion: 2 } };
        state.held = { accountKey: nextAccountKey, akVersion: 2 };

        const after = await client.openDriveKeysOrWhy();
        if (typeof after === "string") throw new Error(after);
        expect(Buffer.from(after.rootKey).equals(Buffer.from(first.rootKey))).toBe(true);
        expect(after.previousSignPublicKeys.map((key) => b64(key))).toEqual([before.signPublicKey]);
        expect(
            await driveKeys.verifyRootEnvelope(unb64(proposal.signPublicKey), unb64(state.stored!.rootSignature), { userId: USER, dkVersion: 2 }, unb64(proposal.rootEnvelope))
        ).toBe(true);
        const previous = await client.previousDriveKeys(after, 2);
        expect(previous).toHaveLength(1);
        expect(previous[0]!.rootKey && Buffer.from(previous[0]!.rootKey).equals(Buffer.from(first.rootKey))).toBe(true);
    });

    it("does not take a record signed by another key as proof", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        const outsiderRoot = driveKeys.generateFolderKey();
        state.nodes = [await signedFolderUnder(outsiderRoot, driveKeys.generateDriveKey())];
        state.stored = { ...state.stored, rootEnvelope: await rootSealedByOutsider(outsiderRoot), rootSignature: null };
        expect(await client.openDriveKeysOrWhy()).toBe("unverified");
    });
});

describe("approving an agent's grant", () => {
    it("seals the item key to that grant only, and refuses the device the request came from", async () => {
        const pair = await driveKeys.generateGrantKeyPair();
        const grant = {
            id: "0193b1d2-0000-7000-8000-000000000001",
            nodeId: "node-1",
            agent: "polar" as const,
            fromThisDevice: false,
            publicKey: Buffer.from(pair.publicKey).toString("base64url"),
            ttlSeconds: 900,
            expiresAt: new Date().toISOString()
        };
        const itemKey = driveKeys.generateFolderKey();
        expect(await client.approveGrant({ ...grant, fromThisDevice: true }, itemKey)).toBe("same-device");
        expect(await client.approveGrant(grant, itemKey)).toBe("ok");
        const sent = JSON.parse(state.bodies.at(-1)!) as { sealedKey: string };
        const opened = await driveKeys.openKeyFromGrant(pair.privateKey, new Uint8Array(Buffer.from(sent.sealedKey, "base64url")), { grantId: grant.id, nodeId: grant.nodeId });
        expect(opened).toEqual(itemKey);
    });
});

/**
 * The Drive key, browser half (`lib/drive/e2ee/key-client.ts`), against a fake
 * of `/api/drive/e2ee` that keeps what the real route keeps.
 *
 * Pinned: a Drive key is made only from the account key this browser holds
 * and the account published; it opens again on that browser with the root
 * key; a swapped envelope or public key opens nothing; neither key reaches the
 * server; and a grant is sealed so only that grant's key opens it.
 */

import * as account from "@polaris/chat-crypto/account-key";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    keyState: null as null | { userId: string; accountKey: { akVersion: number } | null },
    held: null as null | { accountKey: Uint8Array; akVersion: number },
    published: true,
    stored: null as null | Record<string, unknown>,
    bodies: [] as string[]
}));

vi.mock("@polaris/chat-crypto/device-lock", () => ({
    openDeviceLock: async () => (state.held ? { accountKey: state.held.accountKey.slice(), akVersion: state.held.akVersion } : null)
}));

vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    keyState: async () => state.keyState,
    deviceStore: () => ({}),
    publishedKeyVerifier: () => ({ verify: async () => state.published })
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
    state.bodies = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const text = String(init.body);
        state.bodies.push(text);
        const body = JSON.parse(text) as { op: string } & Record<string, unknown>;
        if (body.op === "state")
            return respond(200, { userId: USER, served: "on", state: "off", padding: true, hasRecoveryKit: true, akVersion: 1, items: {}, key: state.stored });
        if (body.op === "create-drive-key") {
            if (state.stored) return respond(409, { error: "exists" });
            const { op: _op, ...key } = body;
            state.stored = key;
            return respond(200, { created: true });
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

    it("does not open on a browser holding another account key", async () => {
        expect(await client.setUpDriveKey()).toBe("created");
        state.held = { accountKey: account.generateAccountKey(), akVersion: 1 };
        expect(await client.openDriveKeys()).toBeNull();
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

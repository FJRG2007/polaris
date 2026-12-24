/**
 * BUG-0257: a password sign-in on a new device, and the page moving on right
 * after it. The phone app's move is a whole page load, which aborts every
 * request still in flight; the account key used to be opened by background
 * work that needed one more request, so a new phone never received it.
 *
 * Driven through the real sign-in client, the real account-key client and the
 * real IndexedDB store code, against a fake of `/api/e2ee/sign-in` and
 * `/api/e2ee/keys`. Only OPAQUE's exchange is stubbed: its lock key is a fixed
 * secret, so the released envelope is a real one sealed under it.
 */

import "fake-indexeddb/auto";
import * as locks from "@polaris/chat-crypto/locks";
import * as account from "@polaris/chat-crypto/account-key";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as passwordLock from "@polaris/chat-crypto/password-lock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = new Uint8Array(32).fill(5);

vi.mock("@polaris/chat-crypto/password-lock", async (original) => {
    const real = await original<typeof import("@polaris/chat-crypto/password-lock")>();
    return {
        ...real,
        startPasswordLogin: async () => ({ state: "s", startLoginRequest: "r".repeat(32) }),
        finishPasswordLogin: async () => ({ finishLoginRequest: "f".repeat(32), lockKey: await locks.importLockSecret(SECRET) })
    };
});
// The worker runs the same steps; vitest has no Worker, so they run here.
vi.mock("@/lib/chat/e2ee/password-worker-client", () => import("@polaris/chat-crypto/password-lock"));
vi.mock("@/lib/captcha/client", () => ({ captchaProof: async () => null }));

let counter = 0;
let userId = "";
let published: { akVersion: number; signPublicKey: string; hpkePublicKey: string };
let envelope: string;
/** The page has moved on: every request from now on is aborted, as a page load does. */
let leftPage = false;

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function respond(url: string, init: RequestInit): Promise<Response> {
    if (leftPage) throw new DOMException("The operation was aborted.", "AbortError");
    const body = JSON.parse(init.body as string) as { op: string };
    if (String(url).includes("/api/e2ee/sign-in")) {
        if (body.op === "sign-in-start") return reply({ loginId: "l", loginResponse: "x", userId });
        if (body.op === "sign-in-finish") return reply({ challenged: false, passwordLock: { akVersion: published.akVersion, envelope } });
    }
    if (body.op === "state")
        return reply({ userId, adopted: true, accountKey: { ...published, hasPasswordLock: true, passkeyLocks: [] } });
    return reply({ error: "invalid" }, 400);
}

/** An account made on another device: a published key and its password lock. */
async function accountElsewhere(akVersion = 1): Promise<Uint8Array> {
    const accountKey = account.generateAccountKey();
    const keys = await account.accountPublicKeys(accountKey);
    published = { akVersion, signPublicKey: text(keys.signPublicKey), hpkePublicKey: text(keys.hpkePublicKey) };
    envelope = text(await passwordLock.sealWithPassword(accountKey, await locks.importLockSecret(SECRET), userId, akVersion));
    return accountKey;
}

/** A fresh copy of the browser modules, as the page after a load has. */
async function loadPage() {
    vi.resetModules();
    return {
        signIn: await import("../../../src/lib/chat/e2ee/sign-in-client"),
        keys: await import("../../../src/lib/chat/e2ee/account-key-client")
    };
}

const store = () => deviceLock.indexedDbDeviceLockStore();

beforeEach(() => {
    counter++;
    userId = `0190a1b2-0000-7000-8000-${String(counter).padStart(12, "0")}`;
    leftPage = false;
    vi.stubGlobal("fetch", respond);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("a new device signing in with the password", () => {
    it("holds the account key before the form leaves the page", async () => {
        const accountKey = await accountElsewhere();
        const { signIn, keys } = await loadPage();
        expect(await signIn.signInWithOpaque("fay@example.test", "pw")).toEqual({ challenged: false });
        expect(await signIn.settledWithin()).toBe(true);
        // The page moves on now, and nothing it still needed is cut off.
        leftPage = true;
        const held = await deviceLock.openDeviceLock(store(), userId);
        expect(held && text(held.accountKey)).toBe(text(accountKey));
        // The copy put aside for a page that moves on is gone once kept.
        expect(await deviceLock.openDeviceLock(store(), keys.releasedKeySlot(userId))).toBeNull();
    });

    it("still gets the key when the page is loaded again right after the sign-in", async () => {
        const accountKey = await accountElsewhere();
        const first = await loadPage();
        expect(await first.signIn.signInWithOpaque("fay@example.test", "pw")).toEqual({ challenged: false });
        // The phone app's whole page load, the moment the sign-in was answered.
        leftPage = true;
        await first.signIn.backgroundIdle();
        expect(await deviceLock.openDeviceLock(store(), userId)).toBeNull();

        leftPage = false;
        const next = await loadPage();
        const hpke = await next.keys.deviceAccountHpke();
        expect(hpke && text(hpke.hpkePublicKey)).toBe(published.hpkePublicKey);
        const held = await deviceLock.openDeviceLock(store(), userId);
        expect(held && text(held.accountKey)).toBe(text(accountKey));
        expect(await deviceLock.openDeviceLock(store(), next.keys.releasedKeySlot(userId))).toBeNull();
    });

    it("drops a put-aside key the account no longer publishes, and keeps nothing from it", async () => {
        await accountElsewhere(1);
        const first = await loadPage();
        await first.signIn.signInWithOpaque("fay@example.test", "pw");
        leftPage = true;
        await first.signIn.backgroundIdle();

        // Rotated elsewhere before this browser came back.
        const rotated = account.generateAccountKey();
        const keysOf = await account.accountPublicKeys(rotated);
        published = { akVersion: 2, signPublicKey: text(keysOf.signPublicKey), hpkePublicKey: text(keysOf.hpkePublicKey) };
        leftPage = false;
        const next = await loadPage();
        expect(await next.keys.deviceAccountHpke()).toBeNull();
        expect(await deviceLock.openDeviceLock(store(), userId)).toBeNull();
        expect(await deviceLock.openDeviceLock(store(), next.keys.releasedKeySlot(userId))).toBeNull();
    });

    it("stops waiting when the key step hangs, so the sign-in always finishes", async () => {
        await accountElsewhere();
        const { signIn } = await loadPage();
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const body = JSON.parse(init.body as string) as { op: string };
            if (body.op === "state") return new Promise<Response>(() => undefined);
            return respond(url, init);
        });
        await signIn.signInWithOpaque("fay@example.test", "pw");
        expect(await signIn.settledWithin(50)).toBe(false);
        // The key was still put aside before the step hung.
        const { keys } = await loadPage();
        expect(await deviceLock.openDeviceLock(store(), keys.releasedKeySlot(userId))).not.toBeNull();
    });
});

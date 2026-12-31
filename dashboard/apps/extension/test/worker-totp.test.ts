/**
 * A two-factor setup found on a page, through the real worker: held, offered,
 * saved into the vault on a click, and never handed back to the page.
 */

import { fakeBrowser } from "wxt/testing/fake-browser";
import { KDF_PBKDF2, type KdfSettings } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reply, Request } from "../src/lib/messages";
import { createVaultKeys, decrypt, encrypt, type SymmetricKey } from "@polaris/vault-crypto";

const EMAIL = "someone@example.com";
const PASSWORD = "the master password";
const ORIGIN = "https://polaris.example";
const SITE = { tabId: 7, url: "https://accounts.shop.example.org/signin" };

/** Far below a real vault's cost: this is about the worker, not the derivation. */
const PBKDF2: KdfSettings = {
    kdf: KDF_PBKDF2,
    kdfIterations: 1000,
    kdfMemory: null,
    kdfParallelism: null
};

/** What the stub server holds right now. */
let ciphers: Record<string, unknown>[] = [];

function server(input: RequestInfo | URL): Promise<Response> {
    const address = String(input instanceof Request ? input.url : input);
    if (address === `${ORIGIN}/vault/api/accounts/revision-date`) {
        return Promise.resolve(new Response("1"));
    }
    if (address.startsWith(`${ORIGIN}/vault/api/sync`)) {
        return Promise.resolve(
            new Response(JSON.stringify({ profile: { email: EMAIL }, ciphers }), {
                headers: { "content-type": "application/json" }
            })
        );
    }
    return Promise.resolve(new Response("", { status: 503 }));
}

/** Ask the worker as the inline script on SITE does. */
async function ask(request: Request, from = SITE): Promise<Reply> {
    let answer: (reply: Reply) => void = () => {};
    const replied = new Promise<Reply>((resolve) => (answer = resolve));
    const sender = { id: fakeBrowser.runtime.id, tab: { id: from.tabId } as never, url: from.url };
    const held = await fakeBrowser.runtime.onMessage.trigger(request, sender, answer);
    expect(held).toContain(true);
    return replied;
}

/** A connected browser, signed in as Ada, with its vault locked. */
async function connected(): Promise<SymmetricKey> {
    const { keys, vaultKey } = await createVaultKeys(PASSWORD, EMAIL, PBKDF2);
    await fakeBrowser.storage.local.set({
        "server.origin": ORIGIN,
        "vault.email": EMAIL,
        "link.token": "connection-token"
    });
    await fakeBrowser.storage.session.set({
        "vault.refresh": "refresh-token",
        "vault.accountKey": "account-key",
        "vault.account": { name: "Ada Lovelace", email: EMAIL },
        "vault.access": { token: "access-token", expiresAt: Date.now() + 3_600_000 },
        "vault.wrapped": {
            key: keys.protectedKey,
            privateKey: keys.encryptedPrivateKey,
            kdf: PBKDF2
        }
    });
    return vaultKey;
}

/** Open the vault from the popup and let the sync it starts land. */
async function unlock(): Promise<void> {
    let answer: (reply: Reply) => void = () => {};
    const replied = new Promise<Reply>((resolve) => (answer = resolve));
    await fakeBrowser.runtime.onMessage.trigger(
        { kind: "unlock", password: PASSWORD },
        { id: fakeBrowser.runtime.id },
        answer
    );
    expect((await replied).ok).toBe(true);
    await vi.waitFor(async () => {
        const held = await fakeBrowser.storage.session.get("vault.ciphers");
        expect(held["vault.ciphers"]).toBeTruthy();
    });
}

/** A saved login for the site, as the server stores it. */
async function loginCipher(key: SymmetricKey, username: string, password: string) {
    return {
        id: "shop-login",
        type: 1,
        name: await encrypt("Shop", key),
        login: {
            username: await encrypt(username, key),
            password: await encrypt(password, key),
            uris: [{ uri: await encrypt("https://shop.example.org", key), match: null }]
        }
    };
}


/** Keep what is saved to the vault. */
function recordSaves(): Record<string, any>[] {
    const posted: Record<string, any>[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === `${ORIGIN}/vault/api/ciphers` && init?.method === "POST") {
            posted.push(JSON.parse(String(init.body)));
            return Promise.resolve(new Response("{}"));
        }
        return server(input);
    });
    return posted;
}

const SECRET = "JBSWY3DPEHPK3PXP";
const LINK = `otpauth://totp/Shop:ada?secret=${SECRET}&issuer=Shop`;
const SEEN: Request = { kind: "totpSeen", pictures: ["data:image/png;base64,AAAA"], secret: null };

const SUBMITTED: Request = { kind: "captured", username: "ada", password: "new password 2" };

let decoded: string | null = LINK;

function setupOf(reply: Reply) {
    return reply.ok && "setup" in reply ? reply.setup : null;
}

beforeEach(async () => {
    fakeBrowser.reset();
    vi.resetModules();
    ciphers = [];
    decoded = LINK;
    vi.stubGlobal("fetch", server);
    vi.doMock("@/lib/qr-decode", () => ({
        qrReaders: { decode: async () => decoded, fetchPicture: async () => new Blob() }
    }));
    await import("../src/entrypoints/background");
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("a two-factor setup on a page", () => {
    it("waits for the unlock, then saves into a new login with the password typed", async () => {
        const key = await connected();
        const posted = recordSaves();
        await ask(SUBMITTED);
        const locked = await ask(SEEN);
        expect(setupOf(locked)).toMatchObject({ state: "locked", issuer: "Shop", account: "ada" });
        expect(JSON.stringify(locked)).not.toContain(SECRET);
        await unlock();
        const ready = setupOf(await ask({ kind: "totpPending" }));
        expect(ready).toMatchObject({ state: "ready", target: null, withLogin: true });
        expect(posted).toHaveLength(0);

        const done = await ask({ kind: "totpSave", create: true });
        expect(done).toMatchObject({ ok: true, saved: true, withLogin: true });
        expect(done.ok && "code" in done ? done.code : "").toMatch(/^\d{6}$/);
        expect(await decrypt(posted[0]!.login.totp, key)).toBe(LINK);
        expect(await decrypt(posted[0]!.login.password, key)).toBe("new password 2");
        expect(setupOf(await ask({ kind: "totpPending" }))).toBeNull();
    });

    it("names the saved login it matches, without saving on its own", async () => {
        const key = await connected();
        ciphers = [await loginCipher(key, "ada", "old password 1")];
        await unlock();
        expect(setupOf(await ask(SEEN))).toMatchObject({ target: "Shop", replaces: false });
    });

    it("takes a written key when no picture reads, and stays dismissed", async () => {
        await connected();
        await unlock();
        decoded = "https://example.com/menu";
        expect(setupOf(await ask(SEEN))).toBeNull();
        const written: Request = { kind: "totpSeen", pictures: [], secret: "jbsw y3dp ehpk 3pxp" };
        expect(setupOf(await ask(written))?.state).toBe("ready");
        await ask({ kind: "totpDismiss" });
        expect(setupOf(await ask(written))).toBeNull();
    });

    it("is not offered on Polaris itself, or to another tab", async () => {
        await connected();
        await unlock();
        const own = { tabId: 7, url: `${ORIGIN}/account/security` };
        expect(setupOf(await ask(SEEN, own))).toBeNull();
        await ask(SEEN);
        expect(setupOf(await ask({ kind: "totpPending" }, { ...SITE, tabId: 8 }))).toBeNull();
    });
});

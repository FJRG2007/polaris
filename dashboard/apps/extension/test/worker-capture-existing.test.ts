/**
 * A login submitted on a site that already has it saved, through the real worker.
 *
 * Reported on brand.example: the bar offered "Save this login in Polaris?" for a login
 * that was sitting in the vault, saved for `www.brand.example` - and the first capture
 * there had saved a password cut short with no username at all. These pin each
 * reason that could happen: which host the item is saved for, how the username
 * is written, where the vault keeps the email, a list older than the edit, a
 * login saved with no name, and a sign-in that asks for the email on one page
 * and the password on the next.
 */

import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Reply, Request } from "../src/lib/messages";
import { KDF_PBKDF2, type KdfSettings } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVaultKeys, decrypt, encrypt, type SymmetricKey } from "@polaris/vault-crypto";

const EMAIL = "someone@example.com";
const PASSWORD = "the master password";
const ORIGIN = "https://polaris.example";
const TAB = 7;
const WWW = { tabId: TAB, url: "https://www.brand.example/es/login" };

/** The account and its password, as the person types them. */
const ANA = "ana@example.com";
const SECRET = "Correct-Horse-Battery-9";

/** Far below a real vault's cost: this is about the worker, not the derivation. */
const PBKDF2: KdfSettings = {
    kdf: KDF_PBKDF2,
    kdfIterations: 1000,
    kdfMemory: null,
    kdfParallelism: null
};

/** What the stub server holds right now, and its revision. */
let ciphers: Record<string, unknown>[] = [];
let revision = "1";
/** The writes it received. */
let writes: { method: string; address: string; body: Record<string, unknown> }[] = [];

async function server(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const address = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (address === `${ORIGIN}/vault/api/accounts/revision-date`) return new Response(revision);
    if (address.startsWith(`${ORIGIN}/vault/api/sync`)) {
        return new Response(JSON.stringify({ profile: { email: EMAIL }, ciphers }), {
            headers: { "content-type": "application/json" }
        });
    }
    if (address.startsWith(`${ORIGIN}/vault/api/ciphers`) && method !== "GET") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        writes.push({ method, address, body });
        return new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" }
        });
    }
    return new Response("", { status: 503 });
}

/** Ask the worker as the inline script on a page does. */
async function ask(request: Request, from = WWW): Promise<Reply> {
    let answer: (reply: Reply) => void = () => {};
    const replied = new Promise<Reply>((resolve) => (answer = resolve));
    const sender = { id: fakeBrowser.runtime.id, tab: { id: from.tabId } as never, url: from.url };
    const held = await fakeBrowser.runtime.onMessage.trigger(request, sender, answer);
    expect(held).toContain(true);
    return replied;
}

/** A connected browser, signed in, with its vault locked. */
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

/** A saved brand login, as the server stores it. */
async function brandLogin(
    key: SymmetricKey,
    saved: { username?: string; email?: string; password: string; uri?: string }
): Promise<Record<string, unknown>> {
    return {
        id: "brand-login",
        type: 1,
        revisionDate: "2026-11-30T10:00:00.000Z",
        name: await encrypt("Brand", key),
        login: {
            username: saved.username ? await encrypt(saved.username, key) : null,
            password: await encrypt(saved.password, key),
            uris: [
                { uri: await encrypt(saved.uri ?? "https://www.brand.example", key), match: null }
            ]
        },
        fields: saved.email
            ? [
                  {
                      type: 0,
                      name: await encrypt("Email", key),
                      value: await encrypt(saved.email, key)
                  }
              ]
            : null
    };
}

function offerOf(reply: Reply) {
    return reply.ok && "offer" in reply ? reply.offer : null;
}

function captured(username: string, password: string): Request {
    return { kind: "captured", username, password };
}

beforeEach(async () => {
    fakeBrowser.reset();
    vi.resetModules();
    ciphers = [];
    revision = "1";
    writes = [];
    vi.stubGlobal("fetch", server);
    await import("../src/entrypoints/background");
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("a login that is already saved", () => {
    it("offers nothing on www, the bare name or an account subdomain", async () => {
        const key = await connected();
        ciphers = [await brandLogin(key, { username: ANA, password: SECRET })];
        await unlock();
        for (const url of [
            "https://www.brand.example/es/login",
            "https://brand.example/",
            "https://account.brand.example/sign-in?next=%2F"
        ]) {
            expect(offerOf(await ask(captured(ANA, SECRET), { tabId: TAB, url }))?.kind).toBe(
                "none"
            );
        }
    });

    it("offers nothing when the username is typed in another case, with spaces", async () => {
        const key = await connected();
        ciphers = [await brandLogin(key, { username: ANA, password: SECRET })];
        await unlock();
        expect(offerOf(await ask(captured("  ANA@Example.com ", SECRET)))?.kind).toBe("none");
    });

    it("recognizes it by the email the vault keeps beside the username", async () => {
        const key = await connected();
        ciphers = [
            await brandLogin(key, { username: "ana-member-7", email: ANA, password: SECRET })
        ];
        await unlock();
        expect(offerOf(await ask(captured(ANA, SECRET)))?.kind).toBe("none");
        expect(offerOf(await ask(captured(ANA, "A-new-password-1")))).toMatchObject({
            kind: "update",
            name: "Brand"
        });
    });

    it("offers to update the password of that login, never a second one", async () => {
        const key = await connected();
        ciphers = [await brandLogin(key, { username: ANA, password: SECRET })];
        await unlock();
        expect(offerOf(await ask(captured(ANA, "A-new-password-1")))).toEqual({
            kind: "update",
            name: "Brand",
            username: ANA,
            passwordLength: 16
        });
        expect((await ask({ kind: "saveCaptured" })).ok).toBe(true);
        expect(writes.map((write) => write.method)).toEqual(["PUT"]);
    });

    it("weighs against the login as it was just edited on Polaris, not an older copy", async () => {
        const key = await connected();
        // What the first capture left: a password cut short, no username.
        ciphers = [await brandLogin(key, { password: "Correct-Ho" })];
        await unlock();
        // Corrected by hand on Polaris a moment later.
        ciphers = [await brandLogin(key, { username: ANA, password: SECRET })];
        revision = "2";
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15_000 });
        expect(offerOf(await ask(captured(ANA, SECRET)))?.kind).toBe("none");
    });
});

describe("a login first saved with no username", () => {
    it("is updated with the name and the whole password, not saved twice", async () => {
        const key = await connected();
        ciphers = [await brandLogin(key, { password: "Correct-Ho" })];
        await unlock();
        expect(offerOf(await ask(captured(ANA, SECRET)))).toEqual({
            kind: "update",
            name: "Brand",
            username: ANA,
            passwordLength: SECRET.length
        });
        expect((await ask({ kind: "saveCaptured" })).ok).toBe(true);
        const [write] = writes;
        expect(write?.method).toBe("PUT");
        const login = write?.body["login"] as Record<string, string>;
        expect(await decrypt(login["username"]!, key)).toBe(ANA);
        expect(await decrypt(login["password"]!, key)).toBe(SECRET);
    });
});

describe("a sign-in that asks for the email first and the password next", () => {
    it("saves under the email typed on the page before, even on another site", async () => {
        const key = await connected();
        void key;
        await unlock();
        await ask(captured(ANA, ""), WWW);
        const sso = { tabId: TAB, url: "https://login.account-provider.example/password" };
        expect(offerOf(await ask(captured("", SECRET), sso))).toMatchObject({
            kind: "save",
            username: ANA
        });
    });

    it("keeps the email while the vault is locked", async () => {
        await connected();
        await ask(captured(ANA, ""), WWW);
        expect(offerOf(await ask(captured("", SECRET)))).toEqual({
            kind: "locked",
            name: "www.brand.example",
            username: ANA
        });
    });

    it("does not hand the email to another tab", async () => {
        await connected();
        await unlock();
        await ask(captured(ANA, ""), WWW);
        const other = { tabId: 9, url: WWW.url };
        expect(offerOf(await ask(captured("", SECRET), other))).toMatchObject({
            kind: "save",
            username: null
        });
    });
});

describe("saving from the bar", () => {
    it("refuses a new login with no username, and saves the one typed on the bar", async () => {
        const key = await connected();
        await unlock();
        expect(offerOf(await ask(captured("", SECRET)))?.kind).toBe("save");

        const refused = await ask({ kind: "saveCaptured" });
        expect(refused.ok).toBe(false);
        expect(writes).toHaveLength(0);

        // Still held, so the bar can try again with the name filled in.
        const saved = await ask({ kind: "saveCaptured", username: ` ${ANA} ` });
        expect(saved.ok).toBe(true);
        const [write] = writes;
        expect(write?.method).toBe("POST");
        const login = write?.body["login"] as Record<string, string>;
        expect(await decrypt(login["username"]!, key)).toBe(ANA);
        expect(await decrypt(login["password"]!, key)).toBe(SECRET);
    });

    it("saves a password corrected on the bar in place of the captured one", async () => {
        const key = await connected();
        await unlock();
        await ask(captured(ANA, "Correct-Ho"));
        expect((await ask({ kind: "saveCaptured", password: SECRET })).ok).toBe(true);
        const login = writes[0]?.body["login"] as Record<string, string>;
        expect(await decrypt(login["password"]!, key)).toBe(SECRET);
    });

    it("refuses a correction that carries a control character", async () => {
        await connected();
        await unlock();
        await ask(captured(ANA, SECRET));
        expect((await ask({ kind: "saveCaptured", username: "ana\nadmin" })).ok).toBe(false);
        expect(writes).toHaveLength(0);
    });
});

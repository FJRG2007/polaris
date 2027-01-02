/**
 * The personal recovery kit, browser half (`lib/chat/e2ee/recovery-kit-client.ts`),
 * against a fake of `/api/e2ee/keys` that keeps one recovery envelope per
 * account for the current key version, as the real route does.
 *
 * Pinned: a kit is made only from the key this browser holds and the account
 * published; its code opens the key on a browser that holds none, and the key
 * is kept only through `adoptRecoveredKey`; a wrong, malformed, replaced or
 * stale code opens nothing; and the code itself never reaches the server.
 */

import * as account from "@polaris/chat-crypto/account-key";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    keyState: null as null | {
        userId: string;
        identity: { email: string } | null;
        adopted?: boolean;
        accountKey: {
            akVersion: number;
            hasRecoveryCode?: boolean;
            hasPasswordLock?: boolean;
            passkeyLocks?: { lockId: string; akVersion: number; envelope: string }[];
        } | null;
    },
    held: null as null | { accountKey: Uint8Array; akVersion: number },
    published: true,
    adopt: true,
    adopted: [] as { userId: string; accountKey: Uint8Array; akVersion: number }[],
    setUps: 0,
    stored: null as null | { akVersion: number; envelope: string },
    bodies: [] as string[],
    down: false,
    storeDown: false
}));

// The real seal, with fewer iterations so the suite stays fast.
vi.mock("@polaris/chat-crypto/recovery-code", async (original) => {
    const real = await original<typeof import("@polaris/chat-crypto/recovery-code")>();
    return {
        ...real,
        sealWithRecoveryCode: (key: Uint8Array, code: string, userId: string, akVersion: number) =>
            real.sealWithRecoveryCode(key, code, userId, akVersion, 1000),
        openWithRecoveryCode: (envelope: Uint8Array, code: string, userId: string, akVersion: number) =>
            real.openWithRecoveryCode(envelope, code, userId, akVersion, 1000)
    };
});

vi.mock("@polaris/chat-crypto/device-lock", () => ({
    openDeviceLock: async () => (state.held ? { accountKey: state.held.accountKey.slice(), akVersion: state.held.akVersion } : null)
}));

vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    keyState: async () => state.keyState,
    deviceStore: () => ({
        read: async () => {
            if (state.storeDown) throw new Error("Connection to Indexed Database server lost");
            return null;
        }
    }),
    publishedKeyVerifier: () => ({ verify: async () => state.published }),
    setUpAccountKey: async () => {
        state.setUps++;
        if (!state.keyState) return false;
        heldAccount();
        return true;
    },
    adoptRecoveredKey: async (userId: string, accountKey: Uint8Array, akVersion: number) => {
        state.adopted.push({ userId, accountKey: accountKey.slice(), akVersion });
        return state.adopt;
    }
}));

const kit = await import("@/lib/chat/e2ee/recovery-kit-client");

const USER = "user-alice";

/** The fake route: what the real handler answers for the two kit ops. */
async function fakeRoute(_input: unknown, init?: RequestInit): Promise<Response> {
    if (state.down) throw new TypeError("network down");
    const raw = String(init?.body ?? "");
    state.bodies.push(raw);
    const body = JSON.parse(raw) as { op: string; akVersion?: number; envelope?: string };
    const current = state.keyState?.accountKey?.akVersion;
    if (body.op === "put-recovery-code") {
        if (body.akVersion !== current) return Response.json({ error: "stale" }, { status: 409 });
        state.stored = { akVersion: body.akVersion!, envelope: body.envelope! };
        return Response.json({ stored: true });
    }
    if (body.op === "recovery-code-envelope") return Response.json({ lock: state.stored });
    return Response.json({ error: "unknown" }, { status: 400 });
}

/** Alice with a published key at `akVersion`, held on this browser. */
function heldAccount(akVersion = 1): Uint8Array {
    const accountKey = account.generateAccountKey();
    state.keyState = { userId: USER, identity: { email: "alice@example.com" }, accountKey: { akVersion } };
    state.held = { accountKey, akVersion };
    return accountKey;
}

/** The same account on a browser that holds no key. */
function freshBrowser(): void {
    state.held = null;
}

beforeEach(() => {
    state.storeDown = false;
    state.keyState = null;
    state.held = null;
    state.published = true;
    state.adopt = true;
    state.adopted.length = 0;
    state.setUps = 0;
    state.stored = null;
    state.bodies.length = 0;
    state.down = false;
    vi.stubGlobal("fetch", vi.fn(fakeRoute));
});

describe("where the account and this browser stand", () => {
    it("none without a key, held when this browser has it, missing when it does not", async () => {
        expect(await kit.kitStatus()).toEqual({ kind: "none" });
        heldAccount();
        expect(await kit.kitStatus()).toEqual({ kind: "held", userId: USER, email: "alice@example.com", saved: false, locks: { password: false, passkey: false, adopted: false } });
        state.keyState!.accountKey!.hasRecoveryCode = true;
        freshBrowser();
        expect(await kit.kitStatus()).toEqual({ kind: "missing", userId: USER, email: "alice@example.com", saved: true, locks: { password: false, passkey: false, adopted: false } });
        // A device copy of an older version is not "held".
        state.held = { accountKey: account.generateAccountKey(), akVersion: 0 };
        expect((await kit.kitStatus()).kind).toBe("missing");
        // Nor is a copy at the current version that is not the key the account published (BUG-0295).
        heldAccount();
        state.published = false;
        expect((await kit.kitStatus()).kind).toBe("missing");
    });
});

describe("a key store that does not answer", () => {
    it("is never read as a browser without the key", async () => {
        heldAccount();
        state.storeDown = true;
        expect(await kit.kitStatus()).toEqual({ kind: "none" });
    });
});

describe("a new account on the security page", () => {
    it("gets its first key there with setUp, so the kit can be made; plain status never makes one", async () => {
        state.keyState = { userId: USER, identity: { email: "alice@example.com" }, accountKey: null };
        expect(await kit.kitStatus()).toEqual({ kind: "none" });
        expect(state.setUps).toBe(0);
        expect(await kit.kitStatus({ setUp: true })).toEqual({ kind: "held", userId: USER, email: "alice@example.com", saved: false, locks: { password: false, passkey: false, adopted: false } });
        expect(state.setUps).toBe(1);
    });

    it("stays none where sealed chat is not served", async () => {
        state.keyState = null;
        expect(await kit.kitStatus({ setUp: true })).toEqual({ kind: "none" });
        expect(state.setUps).toBe(0);
    });
});

describe("which locks open the key besides this browser (BUG-0295)", () => {
    it("names the password lock, a passkey lock at the current version, and whether the account is on OPAQUE", async () => {
        heldAccount(2);
        freshBrowser();
        state.keyState!.adopted = true;
        state.keyState!.accountKey!.hasPasswordLock = true;
        state.keyState!.accountKey!.passkeyLocks = [{ lockId: "old", akVersion: 1, envelope: "" }];
        const status = await kit.kitStatus();
        expect(status.kind === "missing" && status.locks).toEqual({ password: true, passkey: false, adopted: true });
        state.keyState!.accountKey!.passkeyLocks = [{ lockId: "now", akVersion: 2, envelope: "" }];
        const next = await kit.kitStatus();
        expect(next.kind === "missing" && next.locks.passkey).toBe(true);
    });
});

describe("making a kit", () => {
    it("seals the held key under a new code, and the server never sees the code", async () => {
        heldAccount();
        const code = await kit.createKit();
        expect(code).toMatch(/\S/);
        expect(state.stored?.akVersion).toBe(1);
        const normalized = (await import("@polaris/chat-crypto/recovery-code")).normalizeRecoveryCode(code!)!;
        expect(state.bodies.some((body) => body.includes(code!) || body.includes(normalized))).toBe(false);
    });

    it("refuses when this browser holds no key, or one the account did not publish", async () => {
        heldAccount();
        state.published = false;
        expect(await kit.createKit()).toBeNull();
        state.published = true;
        freshBrowser();
        expect(await kit.createKit()).toBeNull();
        expect(state.stored).toBeNull();
    });

    it("gives no code when the server did not store the envelope", async () => {
        heldAccount();
        state.down = true;
        expect(await kit.createKit()).toBeNull();
    });
});

describe("restoring with the code", () => {
    it("brings the same key back onto a browser that holds none", async () => {
        const accountKey = heldAccount();
        const code = (await kit.createKit())!;
        freshBrowser();
        expect(await kit.restoreWithCode(code)).toBe("restored");
        expect(state.adopted).toHaveLength(1);
        expect(state.adopted[0]!.userId).toBe(USER);
        expect(state.adopted[0]!.akVersion).toBe(1);
        expect([...state.adopted[0]!.accountKey]).toEqual([...accountKey]);
    });

    it("tells a malformed code, a wrong one and a missing kit apart", async () => {
        heldAccount();
        expect(await kit.restoreWithCode("not a code")).toBe("invalid");
        expect(await kit.restoreWithCode(
            (await import("@polaris/chat-crypto/recovery-code")).generateRecoveryCode()
        )).toBe("no-kit");
        await kit.createKit();
        freshBrowser();
        const other = (await import("@polaris/chat-crypto/recovery-code")).generateRecoveryCode();
        expect(await kit.restoreWithCode(other)).toBe("wrong");
        expect(state.adopted).toHaveLength(0);
    });

    it("a replaced kit's old code opens nothing", async () => {
        heldAccount();
        const first = (await kit.createKit())!;
        const second = (await kit.createKit())!;
        freshBrowser();
        expect(await kit.restoreWithCode(first)).toBe("wrong");
        expect(await kit.restoreWithCode(second)).toBe("restored");
    });

    it("a kit for an older key version is no kit at all", async () => {
        heldAccount(1);
        const code = (await kit.createKit())!;
        state.keyState!.accountKey!.akVersion = 2;
        freshBrowser();
        expect(await kit.restoreWithCode(code)).toBe("no-kit");
        expect(state.adopted).toHaveLength(0);
    });

    it("fails when the server cannot be reached or the key is not the published one", async () => {
        heldAccount();
        const code = (await kit.createKit())!;
        freshBrowser();
        state.down = true;
        expect(await kit.restoreWithCode(code)).toBe("failed");
        state.down = false;
        state.adopt = false;
        expect(await kit.restoreWithCode(code)).toBe("failed");
    });
});

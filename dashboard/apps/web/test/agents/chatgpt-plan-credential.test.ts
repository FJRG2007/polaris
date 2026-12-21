/**
 * The stored ChatGPT plan login is renewed by Polaris itself: before it ends,
 * once however many requests ask, with the rotated tokens written back in the
 * `auth.json` shape Codex reads, and a refusal for good becoming a real
 * "sign in again" state. Only the store and the network are replaced.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    provider: string;
    config: string;
    secret: string;
    cipher: Uint8Array;
    expired: boolean;
}

const store = vi.hoisted(() => ({
    row: null as null | { id: string; provider: string; config: string; secret: string; cipher: Uint8Array; expired: boolean },
    version: 1,
    writes: [] as string[],
    flagged: 0
}));

vi.mock("@/lib/agents/model-keys", () => ({
    signinRowFor: vi.fn(async () => (store.row ? { ...store.row } : null)),
    rewriteSigninSecret: vi.fn(async (held: Row, secret: string) => {
        // Compare-and-swap, as the real write: only while the row is the one read.
        if (!store.row || store.row.cipher[0] !== held.cipher[0]) return false;
        store.version += 1;
        store.row = { ...store.row, secret, cipher: new Uint8Array([store.version]), expired: false };
        store.writes.push(secret);
        return true;
    }),
    flagSigninExpired: vi.fn(async () => {
        store.flagged += 1;
        if (store.row) store.row = { ...store.row, expired: true };
    })
}));

import { planAccess } from "@/lib/agents/chatgpt-plan-credential";
import { OPENAI_OAUTH_CLIENT_ID, OPENAI_TOKEN_URL } from "@/lib/agents/signin-direct";
import { planLapsed, planNeedsRefresh, readPlanFile, renewPlanFile } from "@/lib/agents/chatgpt-plan-refresh";

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const encode = (file: object) => Buffer.from(JSON.stringify(file)).toString("base64");
const login = (exp: number, refresh = "refresh-1") =>
    encode({
        OPENAI_API_KEY: null,
        auth_mode: "chatgpt",
        tokens: { id_token: jwt({ email: "a@example.test" }), access_token: jwt({ exp }), refresh_token: refresh, account_id: "acct-1" },
        last_refresh: "2026-12-01T00:00:00.000Z"
    });

const NOW = 1_000_000_000_000;
const SECOND = (offset: number) => Math.floor((NOW + offset) / 1000);

const hold = (secret: string, expired = false) => {
    store.version = 1;
    store.row = { id: "row-1", provider: "codex", config: "{}", secret, cipher: new Uint8Array([1]), expired };
};

const renewal = (access: string, refresh = "refresh-2") => ({
    status: 200,
    json: { access_token: access, refresh_token: refresh, id_token: jwt({ email: "a@example.test" }) }
});

beforeEach(() => {
    store.row = null;
    store.writes = [];
    store.flagged = 0;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("when a login is renewed", () => {
    it("renews inside Codex's five minute window and not before", () => {
        const near = readPlanFile(login(SECOND(4 * 60_000)))!;
        const far = readPlanFile(login(SECOND(6 * 60_000)))!;
        expect(planNeedsRefresh(near, NOW)).toBe(true);
        expect(planNeedsRefresh(far, NOW)).toBe(false);
        expect(planNeedsRefresh(far, NOW, 24 * 3_600_000)).toBe(true);
        expect(planLapsed(readPlanFile(login(SECOND(-1000)))!, NOW)).toBe(true);
        expect(planLapsed(readPlanFile(encode({ tokens: { access_token: "opaque" } }))!, NOW)).toBe(false);
    });

    it("leaves a login with time left alone and asks nobody", async () => {
        hold(login(SECOND(3_600_000)));
        const request = vi.fn();
        const access = await planAccess("u", { request, now: NOW });
        expect(access).toEqual({ state: "ready", stored: store.row!.secret });
        expect(request).not.toHaveBeenCalled();
    });
});

describe("a renewal", () => {
    it("posts Codex's own grant and writes the rotated tokens back in auth.json's shape", async () => {
        hold(login(SECOND(-1000)));
        const newAccess = jwt({ exp: SECOND(864_000_000) });
        const request = vi.fn(async () => renewal(newAccess));
        const access = await planAccess("u", { request, now: NOW });
        expect(request).toHaveBeenCalledWith(OPENAI_TOKEN_URL, {
            method: "POST",
            headers: { accept: "application/json" },
            json: { client_id: OPENAI_OAUTH_CLIENT_ID, grant_type: "refresh_token", refresh_token: "refresh-1" }
        });
        expect(access.state).toBe("ready");
        const written = JSON.parse(Buffer.from(store.writes[0]!, "base64").toString("utf8"));
        expect(written.tokens).toMatchObject({ access_token: newAccess, refresh_token: "refresh-2", account_id: "acct-1" });
        expect(written.auth_mode).toBe("chatgpt");
        expect(written.OPENAI_API_KEY).toBeNull();
        expect(written.last_refresh).toBe(new Date(NOW).toISOString());
    });

    it("keeps a token the answer omits", async () => {
        hold(login(SECOND(-1000)));
        const newAccess = jwt({ exp: SECOND(864_000_000) });
        await planAccess("u", { request: vi.fn(async () => ({ status: 200, json: { access_token: newAccess } })), now: NOW });
        const written = JSON.parse(Buffer.from(store.writes[0]!, "base64").toString("utf8"));
        expect(written.tokens.refresh_token).toBe("refresh-1");
    });

    it("happens once for concurrent calls, so the single-use refresh token is spent once", async () => {
        hold(login(SECOND(-1000)));
        const request = vi.fn(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return renewal(jwt({ exp: SECOND(864_000_000) }));
        });
        const all = await Promise.all(Array.from({ length: 8 }, () => planAccess("u", { request, now: NOW })));
        expect(request).toHaveBeenCalledTimes(1);
        expect(store.writes).toHaveLength(1);
        expect(new Set(all.map((one) => (one as { stored: string }).stored)).size).toBe(1);
    });

    it("hands a boot margin a login the session will not need to renew itself", async () => {
        hold(login(SECOND(3 * 3_600_000)));
        const request = vi.fn(async () => renewal(jwt({ exp: SECOND(864_000_000) })));
        await planAccess("u", { request, now: NOW, margin: 24 * 3_600_000 });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("uses the login another writer stored when the write lost the race", async () => {
        hold(login(SECOND(-1000)));
        const theirs = login(SECOND(864_000_000), "refresh-theirs");
        const request = vi.fn(async () => {
            // Another process rotates and stores first.
            store.version += 1;
            store.row = { ...store.row!, secret: theirs, cipher: new Uint8Array([store.version]) };
            return renewal(jwt({ exp: SECOND(864_000_000) }), "refresh-ours");
        });
        const access = await planAccess("u", { request, now: NOW });
        expect(access).toEqual({ state: "ready", stored: theirs });
    });
});

describe("a login that cannot be renewed", () => {
    it.each([
        ["refresh_token_reused", 401],
        ["refresh_token_expired", 401],
        ["refresh_token_invalidated", 401],
        ["invalid_grant", 400]
    ])("%s is expired, flagged, and not asked again", async (code, status) => {
        hold(login(SECOND(-1000)));
        const request = vi.fn(async () => ({ status, json: { error: code } }));
        expect(await planAccess("u", { request, now: NOW })).toEqual({ state: "expired" });
        expect(store.flagged).toBe(1);
        expect(await planAccess("u", { request, now: NOW })).toEqual({ state: "expired" });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("reads the code from a nested error too", async () => {
        hold(login(SECOND(-1000)));
        const request = vi.fn(async () => ({ status: 400, json: { error: { code: "refresh_token_reused" } } }));
        expect((await planAccess("u", { request, now: NOW })).state).toBe("expired");
    });

    it("uses a newer stored login when the refusal was a rotation by someone else", async () => {
        hold(login(SECOND(-1000)));
        const theirs = login(SECOND(864_000_000), "refresh-theirs");
        const request = vi.fn(async () => {
            store.version += 1;
            store.row = { ...store.row!, secret: theirs, cipher: new Uint8Array([store.version]) };
            return { status: 401, json: { error: "refresh_token_reused" } };
        });
        expect(await planAccess("u", { request, now: NOW })).toEqual({ state: "ready", stored: theirs });
        expect(store.flagged).toBe(0);
    });

    it("is expired when there is no refresh token to spend", async () => {
        hold(login(SECOND(-1000), ""));
        const request = vi.fn();
        expect((await planAccess("u", { request, now: NOW })).state).toBe("expired");
        expect(request).not.toHaveBeenCalled();
    });

    it("is not expired when ChatGPT cannot be reached: a token with time left is still used", async () => {
        hold(login(SECOND(60_000)));
        const down = vi.fn(async () => {
            throw new Error("down");
        });
        expect(await planAccess("u", { request: down, now: NOW })).toEqual({ state: "ready", stored: store.row!.secret });
        hold(login(SECOND(-1000)));
        expect((await planAccess("u", { request: down, now: NOW })).state).toBe("unreachable");
        expect(store.flagged).toBe(0);
        hold(login(SECOND(-1000)));
        expect((await planAccess("u", { request: vi.fn(async () => ({ status: 503, json: {} })), now: NOW })).state).toBe("unreachable");
    });

    it("answers expired at once for a row already flagged, with no network", async () => {
        hold(login(SECOND(3_600_000)), true);
        const request = vi.fn();
        expect(await planAccess("u", { request, now: NOW })).toEqual({ state: "expired" });
        expect(request).not.toHaveBeenCalled();
    });
});

describe("no plan, or one that is not a login", () => {
    it("is none without a stored plan and signed-out for a secret that holds no token", async () => {
        expect(await planAccess("u", { request: vi.fn(), now: NOW })).toEqual({ state: "none" });
        hold(encode({ tokens: {} }));
        expect(await planAccess("u", { request: vi.fn(), now: NOW })).toEqual({ state: "signed-out" });
    });

    it("never logs a token", async () => {
        hold(login(SECOND(-1000)));
        await planAccess("u", { request: vi.fn(async () => ({ status: 401, json: { error: "refresh_token_reused" } })), now: NOW });
        const lines = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
        expect(lines).not.toContain("refresh-1");
    });
});

describe("renewPlanFile", () => {
    it("treats an unreadable answer as transient and a 401 without a code as permanent", async () => {
        const stored = login(SECOND(-1000));
        expect((await renewPlanFile(stored, vi.fn(async () => ({ status: 200, json: {} })), NOW)).kind).toBe("transient");
        expect((await renewPlanFile(stored, vi.fn(async () => ({ status: 401, json: null })), NOW)).kind).toBe("terminal");
        expect((await renewPlanFile(stored, vi.fn(async () => ({ status: 500, json: { error: "x" } })), NOW)).kind).toBe("transient");
    });
});

/**
 * The portal's password proof for an account on OPAQUE: real OPAQUE on both
 * sides (the client module the dashboard's password worker runs), the real
 * service, identification and routes over an in-memory database. It ends in a
 * grant or a second factor, never in a cookie or a session, and the account's
 * network rules refuse it.
 */

import { randomUUID } from "node:crypto";
import * as tokens from "@/lib/router/portal/tokens";
import * as client from "@polaris/chat-crypto/password-lock";
import { beforeEach, describe, expect, it, vi } from "vitest";

const HOST = "polaris.example.com";
const EMAIL = "ana@example.com";
const PASSWORD = "correct horse battery staple";
const USER = "0190a3b2-0000-7000-8000-0000000000aa";
const HASH = "unusable-hash";

const state = vi.hoisted(() => ({
    record: null as null | Record<string, unknown>,
    setup: null as null | Record<string, unknown>,
    logins: new Map<string, Record<string, unknown>>(),
    twoFactor: false,
    rules: "allow" as "allow" | "block",
    granted: [] as string[],
    clear: [] as string[],
    cookies: [] as (string | null)[]
}));

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") })
}));
vi.mock("@polaris/db", () => {
    class PrismaClientKnownRequestError extends Error {}
    const user = () => ({
        id: "0190a3b2-0000-7000-8000-0000000000aa",
        email: "ana@example.com",
        isAdmin: false,
        bannedAt: null,
        twoFactorEnabled: state.twoFactor,
        passwordChangeRequired: false
    });
    const prisma = {
        opaqueServerSetup: {
            findUnique: async () => state.setup,
            create: async ({ data }: { data: Record<string, unknown> }) => (state.setup = data)
        },
        opaqueRecord: { findUnique: async () => state.record },
        opaqueLogin: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const id = randomUUID();
                state.logins.set(id, { ...data, id });
                return { id };
            },
            findUnique: async ({ where }: { where: { id: string } }) =>
                state.logins.get(where.id) ?? null,
            deleteMany: async ({ where }: { where: { id?: string } }) => ({
                count: where.id && state.logins.delete(where.id) ? 1 : 0
            })
        },
        account: { findFirst: async () => ({ password: "unusable-hash" }) },
        user: {
            findUnique: async ({ where }: { where: { email?: string; id?: string } }) =>
                where.email === user().email || where.id === user().id ? user() : null
        },
        userSecurity: { findUnique: async () => null }
    };
    return { prisma, Prisma: { PrismaClientKnownRequestError } };
});
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@polaris/auth", () => ({
    emailForPhone: async () => null,
    emailForUsername: async () => null,
    hashSecret: async () => "h",
    samlDomainPolicies: async () => [],
    spendRecoveryCodeForUser: async () => false,
    verifyTotpForUser: async (_user: string, code: string) => code === "123456",
    verifyAccountPassword: async (_auth: unknown, _user: string, password: string) => {
        state.clear.push(password);
        return true;
    }
}));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: async () => ({
        requireLoginApproval: false,
        requireSecondFactor: false
    }),
    phishingResistantRequiredFor: async () => false
}));
vi.mock("@/lib/device-approval", () => ({
    canApproveFromBrowser: async () => false,
    askSignedInDevices: async () => ({ ok: false })
}));
vi.mock("@/lib/mobile/sign-in-approval", () => ({
    phoneCanApprove: async () => false,
    collectDeviceApproval: async () => ({ state: "expired" })
}));
vi.mock("@/lib/router/portal/network-rules", () => ({ portalRules: async () => state.rules }));
vi.mock("@/lib/router/portal/device-request", () => ({ DEVICE_REQUEST_MS: 300_000 }));
vi.mock("@/lib/session", () => ({ guardedUser: async () => null }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.7" }));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => ["polaris.example.com"] }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/router/portal/service", () => ({
    PortalRefusal: class extends Error {},
    readTicket: async () => ({ r: "a", n: "guest1", mac: "M", dst: "", exp: 1 }),
    portalView: async () => ({ name: "Guests", config: { terms: "" } }),
    grantReturn: async (_ticket: unknown, userId: string) => {
        state.granted.push(userId);
        return "http://10.99.20.2/guest-portal?g=grant";
    },
    termsDigest: (terms: string) => `t:${terms}`,
    sealPortalState: async (value: object, lasts: number) =>
        tokens.sealState("s".repeat(32), {
            ...value,
            exp: Date.now() + lasts
        } as tokens.PortalState),
    openPortalState: async (token: string) => tokens.openState("s".repeat(32), token, Date.now())
}));

vi.mock("@/lib/chat/e2ee/password-worker-client", async () => {
    const real = await import("@polaris/chat-crypto/password-lock");
    return {
        startPasswordLogin: real.startPasswordLogin,
        finishPasswordLogin: real.finishPasswordLogin
    };
});

const opaque = await import("@/lib/chat/e2ee/opaque-service");
const screen = await import("@/app/oauth/guest-network/prove");
const { identifyByPassword } = await import("@/lib/router/portal/identify");
const proof = await import("@/app/api/router/portal/account/proof/route");
const form = await import("@/app/api/router/portal/account/route");

const headers = (type: string) => ({
    host: HOST,
    "x-forwarded-proto": "https",
    origin: `https://${HOST}`,
    "content-type": type
});

async function post(body: object) {
    const answer = await proof.POST(
        new Request(`https://${HOST}/api/router/portal/account/proof`, {
            method: "POST",
            headers: headers("application/json"),
            body: JSON.stringify(body)
        })
    );
    state.cookies.push(answer.headers.get("set-cookie"));
    return (await answer.json()) as Record<string, string>;
}

/** Both OPAQUE steps, as the portal page runs them. */
async function prove(password: string) {
    const started = await client.startPasswordLogin(password);
    const step = await post({
        op: "start",
        ticket: "good",
        identifier: EMAIL,
        startLoginRequest: started.startLoginRequest
    });
    const finished = await client.finishPasswordLogin({
        state: started.state,
        loginResponse: step.loginResponse!,
        password,
        userId: step.userId!,
        ksfVersion: 2
    });
    return post({
        op: "finish",
        ticket: "good",
        loginId: step.loginId,
        finishLoginRequest: finished.finishLoginRequest,
        accept: false
    });
}

beforeEach(async () => {
    state.twoFactor = false;
    state.rules = "allow";
    state.granted.length = 0;
    state.clear.length = 0;
    state.cookies.length = 0;
    if (state.record) return;
    const registration = await client.startPasswordRegistration(PASSWORD);
    const made = await client.finishPasswordRegistration({
        state: registration.state,
        registrationResponse: await opaque.registrationResponse(
            USER,
            registration.registrationRequest
        ),
        password: PASSWORD,
        userId: USER
    });
    state.record = {
        record: made.registrationRecord,
        passwordTag: opaque.passwordTag(HASH),
        verifiedAt: new Date(),
        ksfVersion: made.ksfVersion
    };
}, 60_000);

describe("an account on OPAQUE at the portal", () => {
    it("gets the grant by proving the password, and no session", async () => {
        expect((await prove(PASSWORD)).next).toContain("g=grant");
        expect(state.granted).toEqual([USER]);
        expect(state.cookies.every((cookie) => cookie === null)).toBe(true);
    }, 60_000);

    it("still owes its second factor before the grant", async () => {
        state.twoFactor = true;
        const next = (await prove(PASSWORD)).next!;
        expect(state.granted).toHaveLength(0);
        const step = new URL(next, `https://${HOST}`).searchParams.get("w")!;
        const answer = await form.POST(
            new Request(`https://${HOST}/api/router/portal/account`, {
                method: "POST",
                headers: headers("application/x-www-form-urlencoded"),
                body: new URLSearchParams({ action: "code", ticket: "good", step, code: "123456" })
            })
        );
        expect(await answer.text()).toContain("g=grant");
        expect(answer.headers.get("set-cookie")).toBeNull();
        expect(state.granted).toEqual([USER]);
    }, 60_000);

    it("refuses a wrong password without the password ever leaving the screen", async () => {
        const sent: string[] = [];
        vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
            sent.push(String(init.body));
            return proof.POST(
                new Request(`https://${HOST}${path}`, {
                    method: "POST",
                    headers: headers("application/json"),
                    body: init.body
                })
            );
        });
        const wrong = "not the password at all";
        expect(await screen.prove("good", EMAIL, wrong, false)).toEqual({ problem: "credentials" });
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.join("\n")).not.toContain(wrong);
        expect(state.clear).toHaveLength(0);
        vi.unstubAllGlobals();
    }, 60_000);

    it("is refused by the account's network rules", async () => {
        state.rules = "block";
        expect(await prove(PASSWORD)).toEqual({ problem: "credentials" });
        expect(state.granted).toHaveLength(0);
    }, 60_000);

    it("never has a password sent in the clear checked", async () => {
        const who = await identifyByPassword(
            EMAIL,
            PASSWORD,
            { ip: null, userAgent: null, brands: null, platform: null },
            "a"
        );
        expect(who).toEqual({ ok: false });
        expect(state.clear).toHaveLength(0);
    });
});

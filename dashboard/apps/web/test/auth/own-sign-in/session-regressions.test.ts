/**
 * The sign-in regressions, driven through Polaris's own auth endpoints with the
 * real session guard behind them: a request is answered by `/get-session`, and
 * the session it names is then judged by `guardSession` over the same rows, so
 * a session the guard ends is gone for the endpoints too.
 *
 * Every move a real device makes keeps its session; a copy used from somewhere
 * else is still ended.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../../../../../packages/auth/src/core/password";
import * as sides from "../../../../../packages/auth/test/helpers/phase5-sides";
import { CookieJar } from "../../../../../packages/auth/test/helpers/cookie-jar";
import {
    ALICE,
    APP,
    CAROL,
    PASSWORD,
    tables
} from "../../../../../packages/auth/test/helpers/two-factor-sides";

const HOME = "198.51.100.10";
const MOBILE = "203.0.113.50";
const ELSEWHERE = "192.0.2.77";
const CHROME =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const CHROME_UPDATED = CHROME.replace("Chrome/140.0.0.0", "Chrome/141.0.0.0");
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";

const world = vi.hoisted(() => ({
    db: {} as Record<string, unknown>,
    ip: "",
    agent: "",
    host: "",
    ownVpn: "",
    pin: "off"
}));

const breach = vi.hoisted(() => ({ notifySessionCompromised: vi.fn() }));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_target, key: string) => world.db[key] }),
    Prisma: { DbNull: null }
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/ended-sessions", () => ({ recordEndedSession: vi.fn(async () => undefined) }));
vi.mock("@/lib/session-device", () => ({
    sessionClient: vi.fn(() => ({
        label: "Chrome on Windows",
        os: "Windows",
        browser: "Chrome",
        claimedOs: null,
        claimedBrowser: null
    }))
}));
vi.mock("@/lib/session-client-version", () => ({ followClientVersion: vi.fn() }));
vi.mock("@/lib/account-lifecycle", () => ({ restoreAccount: vi.fn() }));
vi.mock("@/lib/notifications/session-breach", () => breach);
vi.mock("@/lib/notifications/dispatch", () => ({ notify: vi.fn() }));
vi.mock("@/lib/session-directory", () => ({ describeOrigin: vi.fn(() => "Chrome on Windows") }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: vi.fn(async () => (key: string) => key)
}));
vi.mock("@/lib/account-rules", () => ({
    listAccountRules: vi.fn(async () => []),
    evaluateAccountRequest: vi.fn(async () => ({
        action: "allow",
        source: null,
        ruleName: null,
        country: null,
        vpnExcused: [],
        ownVpnExcused: []
    }))
}));
vi.mock("@/lib/vpn/own-exit", () => ({
    onOwnVpn: vi.fn(async (_user: string, ip: string | null | undefined) => ip === world.ownVpn)
}));
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: vi.fn(async () => ({
        requireSecondFactor: false,
        requireLoginApproval: false
    })),
    owesPhishingResistantSignIn: vi.fn(async () => false),
    owesPhone: vi.fn(async () => false)
}));
vi.mock("@/lib/notifications/session-events", () => ({
    notifySessionOpened: vi.fn(),
    notifySessionsClosed: vi.fn()
}));
vi.mock("@/lib/two-factor-policy-service", () => ({
    beginSignInStepUp: vi.fn(async () => ({ stepUp: null, country: null })),
    STEP_UP_PATH: "/oauth/step-up"
}));
vi.mock("@polaris/auth", () => ({
    TRUST_DEVICE_COOKIE_NAMES: [],
    currentTrustedDevice: () => null,
    consumeSessionRotation: vi.fn(async () => false),
    rememberAccountDevice: vi.fn(),
    resolveSignInRules: vi.fn(async () => ({})),
    resolveEnforcedRules: vi.fn(async () => ({
        allowedCidrs: [],
        allowedCountries: [],
        allowedContinents: []
    })),
    takeSignInRecord: vi.fn(async () => ({
        method: "password",
        secondFactor: null,
        authorizedBy: null
    }))
}));
vi.mock("next/headers", () => ({
    headers: async () => ({ get: () => null }),
    cookies: async () => ({ get: () => undefined, set: () => undefined })
}));
vi.mock("@/lib/request-context", () => ({
    clientHost: vi.fn(async () => world.host),
    clientIp: vi.fn(async () => world.ip),
    clientUserAgent: vi.fn(async () => world.agent),
    clientUserAgentBrands: vi.fn(async () => null),
    clientUserAgentPlatform: vi.fn(async () => null)
}));

import { guardSession } from "@/lib/session-guard";

let passwordHash = "";
beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
});

type Row = Record<string, unknown>;

let fake: ReturnType<typeof tables>;
let side: sides.Phase5Side;
const states = new Map<string, Row>();

function account() {
    return {
        bannedAt: null,
        disabledAt: null,
        deletionRequestedAt: null,
        twoFactorEnabled: false,
        isAdmin: false,
        passwordChangeRequired: false,
        phones: [],
        security: {
            idleLockMinutes: 0,
            sessionMaxMinutes: 0,
            requireLoginApproval: false,
            pinHash: null,
            bindSessionsToClient: true,
            pinSessionsToAddress: world.pin,
            lockdownAt: null
        }
    };
}

const sessionState = {
    findUnique: async ({ where }: { where: { sessionId: string } }) =>
        states.get(where.sessionId) ?? null,
    findFirst: async () => null,
    findMany: async () => [],
    create: async ({ data }: { data: Row }) => {
        const row = {
            pinToAddress: null,
            deviceKey: null,
            deviceName: null,
            vpnExitIp: null,
            stepUp: null,
            lockedAt: null,
            lastSeenAt: new Date(),
            ...data
        };
        states.set(data.sessionId as string, row);
        return row;
    },
    update: async ({ where, data }: { where: { sessionId: string }; data: Row }) =>
        Object.assign(states.get(where.sessionId) ?? {}, data),
    updateMany: async ({ where, data }: { where: { sessionId?: string }; data: Row }) => {
        const row = where.sessionId ? states.get(where.sessionId) : undefined;
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
    }
};

beforeEach(() => {
    vi.clearAllMocks();
    states.clear();
    Object.assign(world, { ip: HOME, agent: CHROME, host: "polaris.example.com" });
    Object.assign(world, { ownVpn: "", pin: "off" });
    fake = tables(passwordHash);
    side = sides.ownPhase5(fake);
    world.db = {
        user: { findUnique: async () => account() },
        session: fake.client.session,
        sessionState,
        blockedDevice: { findUnique: async () => null },
        passkey: { count: async () => 0 },
        rateLimitCounter: { create: async () => ({}), deleteMany: async () => ({ count: 0 }) }
    };
});

interface Ask {
    body?: unknown;
    server?: boolean;
    cookie?: string;
}

async function send(jar: CookieJar, path: string, ask: Ask = {}): Promise<Response> {
    const headers = new Headers({ "user-agent": world.agent, "x-forwarded-for": world.ip });
    const cookie = ask.cookie ?? jar.header();
    if (cookie) headers.set("cookie", cookie);
    if (ask.server) headers.set(sides.SERVER_CALL, "1");
    const post = ask.body !== undefined;
    if (post) {
        headers.set("content-type", "application/json");
        headers.set("origin", APP);
    }
    const response = await side.handle(
        new Request(`${APP}/api/auth${path}`, {
            method: post ? "POST" : "GET",
            headers,
            body: post ? JSON.stringify(ask.body) : undefined
        })
    );
    jar.apply(response);
    return response;
}

const signIn = async (jar: CookieJar, who = "alice") => {
    const response = await send(jar, "/sign-in/email", {
        body: { email: `${who}@example.test`, password: PASSWORD }
    });
    return ((await response.json()) as { token: string }).token;
};

/** One request as the dashboard answers it: the session, then the guard. */
async function visit(jar: CookieJar, from: Partial<typeof world> = {}, cookie?: string) {
    Object.assign(world, from);
    const response = await send(jar, "/get-session", { cookie });
    expect(response.status).toBe(200);
    const found = (await response.json()) as {
        session: { id: string; userId: string; createdAt: string };
    } | null;
    if (!found) return "signed-out" as const;
    const verdict = await guardSession({
        userId: found.session.userId,
        sessionId: found.session.id,
        sessionCreatedAt: new Date(found.session.createdAt)
    });
    return verdict.ok ? found.session.userId : ("ended" as const);
}

const live = () => fake.tables.session!.length;

describe("a device that moves keeps its session", () => {
    it("across Wi-Fi, mobile data, carriers, IPv6 and the LAN name, and back", async () => {
        const jar = new CookieJar();
        await signIn(jar);
        const cookie = jar.header();
        const moves: Partial<typeof world>[] = [
            { ip: HOME },
            { ip: MOBILE },
            { ip: "198.18.4.4" },
            { ip: "2001:db8::10" },
            { ip: "192.168.1.20", host: "lan-192-168-1-20.example.com" },
            { ip: HOME, host: "polaris.example.com" }
        ];
        for (const move of moves) expect(await visit(jar, move)).toBe(ALICE);
        expect(jar.header()).toBe(cookie);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
        expect(live()).toBe(1);
    });

    it("on Polaris's own VPN, even with every session pinned to its address", async () => {
        world.pin = "all";
        const jar = new CookieJar();
        await signIn(jar);
        expect(await visit(jar)).toBe(ALICE);
        expect(await visit(jar, { ip: MOBILE, ownVpn: MOBILE })).toBe(ALICE);
        expect(await visit(jar, { ip: HOME })).toBe(ALICE);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
    });

    it("through a browser or app update", async () => {
        const jar = new CookieJar();
        await signIn(jar);
        expect(await visit(jar)).toBe(ALICE);
        expect(await visit(jar, { agent: CHROME_UPDATED })).toBe(ALICE);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
    });
});

describe("late, retried and simultaneous requests", () => {
    const due = () => {
        // Due for renewal: last renewed more than a day ago.
        for (const row of fake.tables.session!)
            row.expiresAt = new Date(Date.now() + 28 * 86_400_000);
    };

    it("two tabs renewing at once both stay signed in, on the same token", async () => {
        const jar = new CookieJar();
        const token = await signIn(jar);
        await visit(jar);
        due();
        const cookie = jar.header();
        expect(await Promise.all([visit(jar, {}, cookie), visit(jar, {}, cookie)])).toEqual([
            ALICE,
            ALICE
        ]);
        expect(fake.tables.session!.map((row) => row.token)).toEqual([token]);
    });

    it("a renewal whose answer was lost leaves the old cookie good, and never shortens it", async () => {
        const jar = new CookieJar();
        await signIn(jar);
        const old = jar.header();
        await visit(jar);
        due();
        const before = (fake.tables.session![0]!.expiresAt as Date).getTime();
        // The browser never receives this answer: it keeps the cookie it had.
        expect(await visit(new CookieJar(), {}, old)).toBe(ALICE);
        expect(await visit(new CookieJar(), { ip: MOBILE }, old)).toBe(ALICE);
        expect((fake.tables.session![0]!.expiresAt as Date).getTime()).toBeGreaterThan(before);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
    });

    it("a late request with the cookie of before a switch ends nothing", async () => {
        const jar = new CookieJar();
        const alice = await signIn(jar);
        await visit(jar);
        const late = jar.header();
        await signIn(jar, "carol");
        expect(await visit(jar)).toBe(CAROL);
        // Late with the old cookie, then the new one again.
        expect(await visit(new CookieJar(), {}, late)).toBe(ALICE);
        expect(await visit(jar)).toBe(CAROL);
        await send(jar, "/multi-session/set-active", {
            server: true,
            body: { sessionToken: alice }
        });
        expect(await visit(jar)).toBe(ALICE);
        expect(live()).toBe(2);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
    });
});

describe("several accounts on one device", () => {
    it("each stays signed in through switching, and one signs out alone", async () => {
        const jar = new CookieJar();
        const alice = await signIn(jar);
        expect(await visit(jar)).toBe(ALICE);
        const carol = await signIn(jar, "carol");
        expect(await visit(jar)).toBe(CAROL);
        for (const [token, id] of [
            [alice, ALICE],
            [carol, CAROL],
            [alice, ALICE]
        ] as const) {
            await send(jar, "/multi-session/set-active", {
                server: true,
                body: { sessionToken: token }
            });
            expect(await visit(jar)).toBe(id);
        }
        await send(jar, "/multi-session/revoke", { server: true, body: { sessionToken: alice } });
        expect(await visit(jar)).toBe(CAROL);
        expect(live()).toBe(1);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
    });
});

describe("a session copied to another device is still caught", () => {
    it("from another address, when sessions are pinned", async () => {
        world.pin = "all";
        const jar = new CookieJar();
        await signIn(jar);
        expect(await visit(jar)).toBe(ALICE);
        const copy = jar.header();
        expect(await visit(new CookieJar(), { ip: ELSEWHERE }, copy)).toBe("ended");
        expect(breach.notifySessionCompromised).toHaveBeenCalled();
        expect(await visit(jar, { ip: HOME })).toBe("signed-out");
        expect(live()).toBe(0);
    });

    it("from another browser", async () => {
        const jar = new CookieJar();
        await signIn(jar);
        expect(await visit(jar)).toBe(ALICE);
        expect(await visit(new CookieJar(), { agent: FIREFOX }, jar.header())).toBe("ended");
        expect(breach.notifySessionCompromised).toHaveBeenCalled();
        expect(live()).toBe(0);
    });
});

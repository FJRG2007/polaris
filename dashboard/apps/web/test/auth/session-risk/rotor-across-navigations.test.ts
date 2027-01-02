/**
 * One signed-in browser over HTTPS, driven across API calls, screens, a server
 * action, redirects, a DBSC registration and the clock, the way it is used
 * (BUG-0388). Every request goes through the entry the browser's would: the API
 * straight to its route, a screen or server action through the real middleware
 * first, and then the risk engine's hard signals as the session guard runs them
 * (`judgeSessionRisk`). The browser keeps one cookie jar, written only by the
 * responses' cookies.
 *
 * What it guards: the rotor and the DBSC cookie reach every request with the
 * name they were set under, so a session that keeps using its own browser is
 * never asked for its second step again, never ended, and its rotor only moves
 * forward.
 */

import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROOF_OVERDUE_MS, ROTOR_GRACE_MS, ROTOR_MIN_GAP_MS } from "@polaris/core";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_AUTH_SECRET: "test-secret-test-secret-test-secret",
        POLARIS_SECURE_COOKIES: false
    })
}));

/** The headers of the request being answered, as the server sees them. */
let current = new Headers();
/** The browser's cookie jar, by the name each cookie was set under. */
const browser = new Map<string, string>();
vi.mock("next/headers", () => ({
    headers: async () => current,
    cookies: async () => ({
        get: () => undefined,
        set: (name: string, value: string, options: { maxAge?: number } = {}) => {
            if (options.maxAge === 0) browser.delete(name);
            else browser.set(name, value);
        }
    })
}));

interface Row {
    sessionId: string;
    userId: string;
    issuedPlatform: string | null;
    rotorIssued: number;
    rotorSeen: number;
    rotorSeenAt: Date | null;
    rotorLostAt: Date | null;
    keyId: string | null;
    pendingKeyId: string | null;
    provenAt: Date | null;
    proofOverdueSince: Date | null;
    dbscId: string | null;
    dbscOverdueSince: Date | null;
    privateMode: boolean | null;
    fingerprint: unknown;
    addressTrail: unknown;
    score: number;
    level: string;
    reasons: unknown;
    deviceState: string | null;
    ceilingMinutes: number | null;
    stepUpFactor: number | null;
    policyReasons: unknown;
}
const rows = new Map<string, Row>();
const prisma = {
    sessionRisk: {
        findUnique: async ({ where }: { where: { sessionId: string } }) =>
            rows.get(where.sessionId) ?? null,
        create: async ({ data }: { data: Row }) => data,
        count: async () => 0,
        findMany: async () => [],
        update: async ({
            where,
            data
        }: {
            where: { sessionId: string };
            data: Record<string, unknown>;
        }) => Object.assign(rows.get(where.sessionId) as Row, data),
        updateMany: async ({
            where,
            data
        }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
        }) => {
            const row = rows.get(where.sessionId as string);
            if (!row) return { count: 0 };
            const matches = Object.entries(where).every(
                ([key, value]) => (row as unknown as Record<string, unknown>)[key] === value
            );
            if (!matches) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
        }
    },
    userSecurity: { findUnique: async () => null }
};
vi.mock("@polaris/db", () => ({ prisma, Prisma: { DbNull: null } }));
const asked: string[] = [];
vi.mock("@/lib/two-factor-policy-service", () => ({
    askSessionAgain: async (_user: string, sessionId: string) => {
        asked.push(sessionId);
        return true;
    }
}));
vi.mock("@polaris/auth", () => ({
    TRUST_DEVICE_COOKIE_NAMES: [],
    currentTrustedDevice: () => null
}));
const restores = { left: 10 };
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: restores.left-- > 0, retryAfterMs: 0 })
}));
const audit: string[] = [];
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (entry: { action: string }) => {
        audit.push(entry.action);
    }
}));
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
vi.mock("@/lib/device-trust", () => ({ requestFromTrustedDevice: async () => false }));
vi.mock("@/lib/device-sessions/device-key", () => ({
    requestDeviceMarks: async () => ({ browserMark: null, machineMark: null })
}));
const revoked: string[] = [];
/** What the guard answers when it turns the browser away; null while it serves. */
let turnedAway: Record<string, unknown> | null = null;
vi.mock("@/lib/session-guard", () => ({
    guardSession: async () => turnedAway ?? { ok: true },
    revokeStolenSession: async (_user: string, _session: string, verdict: { breach: string }) => {
        revoked.push(verdict.breach);
    }
}));
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => (turnedAway ? null : { id: "user-a" }),
    resolveSession: async () => ({
        id: "user-a",
        sessionId: "session-a",
        sessionCreatedAt: new Date()
    })
}));
vi.mock("@/lib/same-origin", () => ({ sameOrigin: () => true }));
vi.mock("@/lib/request-context", () => ({ clientUserAgentPlatform: async () => "Windows" }));
vi.mock("@/lib/session-risk/extension", () => ({ attestationValid: async () => false }));

const { middleware } = await import("@/middleware");
const { judgeSessionRisk } = await import("@/lib/session-risk/engine");
const { dbscSetCookie, rotorValue } = await import("@/lib/session-risk/cookies");
const keys = await import("@/lib/session-risk/keys");
const route = await import("@/app/api/session/risk/route");

const ORIGIN = "https://polaris.fixture.test";
const ROTOR = "__Host-polaris.session_rotor";
const DBSC = "__Host-polaris.dbsc";

function cookieHeader(): string {
    return Array.from(browser, ([name, value]) => `${name}=${value}`).join("; ");
}

/** An API request: no middleware, the Cookie header as the browser sent it. */
function onApi(cookie = cookieHeader()): void {
    current = new Headers({ cookie, "x-forwarded-proto": "https" });
}

/** A screen, server action or redirect target: through the middleware first. */
function onScreen(path: string, init: { method?: string; action?: boolean } = {}): void {
    const sent = new Headers({ cookie: cookieHeader(), "x-forwarded-proto": "https" });
    if (init.action) sent.set("next-action", "0123456789abcdef");
    const response = middleware(
        new NextRequest(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers: sent })
    );
    for (const cookie of response.cookies.getAll()) browser.set(cookie.name, cookie.value);
    current = new Headers({
        cookie: response.headers.get("x-middleware-request-cookie") ?? "",
        "x-forwarded-proto": "https"
    });
}

/** The hard signals, as the session guard runs them on the request in `current`. */
function guard() {
    return judgeSessionRisk({
        sessionId: "session-a",
        sessionCreatedAt: new Date(),
        risk: rows.get("session-a") as never,
        ip: "10.0.0.1",
        platform: "Windows",
        bindClient: true
    });
}

/** The browser's proof call, its cookies landing in the jar. */
async function prove(): Promise<void> {
    onApi();
    const response = await route.POST(
        new Request(`${ORIGIN}/api/session/risk`, {
            method: "POST",
            headers: { origin: ORIGIN, "content-type": "application/json" },
            body: JSON.stringify({
                challenge: keys.issueChallenge("session-a", "proof"),
                proof: null,
                keyMissing: false,
                capable: false,
                privateMode: null,
                fingerprint: {},
                extension: null
            })
        })
    );
    expect(response.status).toBe(200);
}

/** Every screen a person reaches in a minute of use, each one guarded. */
async function browse(): Promise<void> {
    for (const path of ["/home", "/chat", "/account/security"]) {
        onScreen(path);
        expect(await guard()).toBeNull();
    }
    onScreen("/home", { method: "POST", action: true });
    expect(await guard()).toBeNull();
    // Where the action redirected to.
    onScreen("/drive");
    expect(await guard()).toBeNull();
    onApi();
    expect(await guard()).toBeNull();
}

function hold(name: string, line: string): void {
    browser.set(name, line.slice(name.length + 1, line.indexOf(";")));
}

const row = (): Row => ({
    sessionId: "session-a",
    userId: "user-a",
    issuedPlatform: "Windows",
    rotorIssued: 0,
    rotorSeen: 0,
    rotorSeenAt: null,
    rotorLostAt: null,
    keyId: null,
    pendingKeyId: null,
    provenAt: null,
    proofOverdueSince: null,
    dbscId: null,
    dbscOverdueSince: null,
    privateMode: null,
    fingerprint: null,
    addressTrail: [],
    score: 0,
    level: "low",
    reasons: [],
    deviceState: "known",
    ceilingMinutes: null,
    stepUpFactor: null,
    policyReasons: []
});

let clock = Date.parse("2026-12-13T16:50:00Z");
const advance = (ms: number) => {
    clock += ms;
    vi.setSystemTime(clock);
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    clock = Date.parse("2026-12-13T16:50:00Z");
    vi.setSystemTime(clock);
    rows.clear();
    rows.set("session-a", row());
    browser.clear();
    browser.set("__Host-polaris.session_token", "token");
    browser.set("__Host-polaris.browser_mark", "m".repeat(43));
    asked.length = 0;
    audit.length = 0;
    revoked.length = 0;
    turnedAway = null;
    restores.left = 10;
});

afterEach(() => {
    vi.useRealTimers();
});

describe("one session across navigations", () => {
    it("is never asked again or ended while its own browser keeps using it", async () => {
        await prove();
        expect(browser.get(ROTOR)).toBe(rotorValue("session-a", 1));
        onApi();
        expect(await guard()).toBeNull();
        expect(rows.get("session-a")?.rotorSeen).toBe(1);

        await browse();

        // A DBSC registration, then screens with its cookie.
        rows.get("session-a")!.dbscId = "dbsc-a";
        hold(DBSC, dbscSetCookie("session-a", "dbsc-a"));
        await browse();
        expect(rows.get("session-a")?.dbscOverdueSince).toBeNull();

        // A new generation once the gap has passed, seen first on a screen.
        advance(ROTOR_MIN_GAP_MS + 1_000);
        await prove();
        expect(browser.get(ROTOR)).toBe(rotorValue("session-a", 2));
        hold(DBSC, dbscSetCookie("session-a", "dbsc-a"));
        onScreen("/home");
        expect(await guard()).toBeNull();
        expect(rows.get("session-a")?.rotorSeen).toBe(2);
        await browse();

        // Well past the proof and DBSC deadlines, the browser refreshing DBSC
        // and proving as it does.
        for (let step = 0; step < 4; step += 1) {
            advance(PROOF_OVERDUE_MS);
            hold(DBSC, dbscSetCookie("session-a", "dbsc-a"));
            await prove();
            await browse();
        }

        expect(asked).toEqual([]);
        expect(revoked).toEqual([]);
        expect(audit).not.toContain("account.session.reconfirm");
        expect(rows.get("session-a")?.rotorSeen).toBe(rows.get("session-a")?.rotorIssued);
        expect(rows.get("session-a")?.rotorIssued).toBeGreaterThan(2);
    });

    it("lets a request that left with the previous generation through within the grace", async () => {
        await prove();
        onApi();
        await guard();
        const previous = cookieHeader();
        advance(ROTOR_MIN_GAP_MS + 1_000);
        await prove();
        onScreen("/home");
        expect(await guard()).toBeNull();
        expect(rows.get("session-a")?.rotorSeen).toBe(2);

        advance(ROTOR_GRACE_MS - 1_000);
        onApi(previous);
        expect(await guard()).toBeNull();
        expect(revoked).toEqual([]);
        expect(asked).toEqual([]);
    });

    it("only unbinds a copy of the cookie with no rotor, and never issues a spent generation", async () => {
        await prove();
        onApi();
        await guard();
        advance(ROTOR_MIN_GAP_MS + 1_000);
        await prove();
        onScreen("/home");
        await guard();
        const spent = rotorValue("session-a", 1);

        // The session cookie alone, somewhere else.
        current = new Headers({
            cookie: "polaris.session_token=token",
            "x-forwarded-proto": "https"
        });
        // A lost signal never asks for the second step again (BUG-0387).
        expect(await guard()).toBeNull();
        expect(asked).toEqual([]);
        expect(rows.get("session-a")?.rotorIssued).toBe(2);

        // The owner's next proof hands the newest generation, never a spent one,
        // and the owner goes on without being asked; once the gap has passed,
        // one never issued before.
        await prove();
        expect(browser.get(ROTOR)).toBe(rotorValue("session-a", 2));
        await browse();
        advance(ROTOR_MIN_GAP_MS + 1_000);
        await prove();
        expect(browser.get(ROTOR)).toBe(rotorValue("session-a", 3));
        expect(browser.get(ROTOR)).not.toBe(spent);
        await browse();
        expect(asked).toEqual([]);
        expect(revoked).toEqual([]);

        // The copied jar's older generation stays spent once the grace is over.
        advance(ROTOR_GRACE_MS + 1_000);
        current = new Headers({
            cookie: `polaris.session_token=token; ${ROTOR}=${spent}`,
            "x-forwarded-proto": "https"
        });
        expect(await guard()).toEqual(expect.objectContaining({ breach: "token-reuse" }));
    });

    /** Two tabs on one jar: the rotor moves to N, a request arrives without it. */
    async function twoTabsThenLoss(): Promise<{ previous: string }> {
        await prove();
        onApi();
        await guard();
        const previous = cookieHeader();
        advance(ROTOR_MIN_GAP_MS + 1_000);
        // Tab one proves and moves the rotor to 2; tab two's request left before.
        await prove();
        onScreen("/home");
        expect(await guard()).toBeNull();
        expect(rows.get("session-a")?.rotorSeen).toBe(2);
        advance(ROTOR_GRACE_MS + 1_000);
        // A request without the rotor: the loss.
        current = new Headers({
            cookie: "polaris.session_token=token",
            "x-forwarded-proto": "https"
        });
        expect(await guard()).toBeNull();
        expect(rows.get("session-a")?.rotorLostAt).toBeInstanceOf(Date);
        return { previous };
    }

    it("lets a tab's request still carrying the previous generation through right after a loss", async () => {
        const { previous } = await twoTabsThenLoss();
        const reconfirms = audit.filter((action) => action === "account.session.reconfirm").length;
        advance(ROTOR_GRACE_MS - 1_000);
        onApi(previous);
        expect(await guard()).toBeNull();
        onScreen("/chat");
        expect(await guard()).toBeNull();
        await browse();
        expect(revoked).toEqual([]);
        expect(asked).toEqual([]);
        expect(audit.filter((action) => action === "account.session.reconfirm").length).toBe(
            reconfirms
        );
    });

    it("refuses the previous generation long after a loss without ending the session", async () => {
        const { previous } = await twoTabsThenLoss();
        advance(ROTOR_GRACE_MS + 1_000);
        onApi(previous);
        expect(await guard()).toBe("stale");
        expect(revoked).toEqual([]);
    });
});

describe("a computer switched off before the newest token reached the disk", () => {
    const KEY = "A".repeat(43);
    const behind = { ok: false, redirect: "/oauth/login", stale: true, provable: true };

    /** The browser's answer, signed by `key` or by nothing. */
    async function answer(key: string | null): Promise<Response> {
        onApi();
        const challenge = keys.issueChallenge("session-a", "proof");
        const signature = createHmac("sha512", keys.deviceSecret("user-a", key ?? KEY))
            .update(keys.proofMessage(challenge))
            .digest("base64url");
        return route.POST(
            new Request(`${ORIGIN}/api/session/risk`, {
                method: "POST",
                headers: { origin: ORIGIN, "content-type": "application/json" },
                body: JSON.stringify({
                    challenge,
                    proof: key ? { keyId: KEY, signature } : null,
                    keyMissing: key === null,
                    capable: true,
                    privateMode: null,
                    fingerprint: {},
                    extension: null
                })
            })
        );
    }

    /** Four hours later, with the generation before the newest. */
    async function comeBackBehind(): Promise<void> {
        Object.assign(rows.get("session-a")!, {
            keyId: KEY,
            rotorIssued: 7,
            rotorSeen: 7,
            rotorSeenAt: new Date(clock)
        });
        browser.set(ROTOR, rotorValue("session-a", 6));
        advance(4 * 60 * 60_000);
        onScreen("/home");
        expect(await guard()).toBe("stale");
        turnedAway = behind;
    }

    it("goes on signed in once its own key answers", async () => {
        await comeBackBehind();
        expect((await answer(KEY)).status).toBe(200);
        expect(browser.get(ROTOR)).toBe(rotorValue("session-a", 8));
        turnedAway = null;
        onScreen("/home");
        expect(await guard()).toBeNull();
        expect(rows.get("session-a")?.rotorSeen).toBe(8);
        expect(audit).toContain("account.session.restored");
        expect(revoked).toEqual([]);
    });

    it.each([
        ["no key", null],
        ["another key", "B".repeat(43)]
    ])("gives a copy of the cookies with %s nothing", async (_name, key) => {
        await comeBackBehind();
        expect((await answer(key)).status).toBe(401);
        expect(browser.get(ROTOR)).toBe(rotorValue("session-a", 6));
        expect(rows.get("session-a")).toMatchObject({ keyId: KEY, rotorIssued: 7, rotorSeen: 7 });
        expect(audit).not.toContain("account.session.restored");
    });

    it("tells it which key to answer with, and nothing about the session", async () => {
        await comeBackBehind();
        onApi();
        const opened = await route.GET();
        expect(await opened.json()).toMatchObject({ keyId: KEY, knownKeyIds: [], status: null });
        expect(opened.headers.get("secure-session-registration")).toBeNull();
    });

    it("stops putting back two browsers that keep putting each other out", async () => {
        await comeBackBehind();
        restores.left = 0;
        expect((await answer(KEY)).status).toBe(401);
    });

    it("answers a session refused for anything else with nothing", async () => {
        await comeBackBehind();
        turnedAway = { ok: false, redirect: "/oauth/lock" };
        expect((await answer(KEY)).status).toBe(401);
        expect((await route.GET()).status).toBe(401);
    });
});

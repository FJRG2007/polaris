/**
 * Polaris's own account endpoints side by side with the library they replace,
 * over identical in-memory tables: each scenario is the same ordered list of
 * requests sent to both, and every answer (status, body, redirect, cookies)
 * and the rows left behind must match. Ids, tokens, signatures and dates are
 * random on both sides, so they are compared by shape and by where they
 * appear. Deleted with the library (docs/own-auth-migration.md, phase 8).
 */

import { betterAuth } from "better-auth";
import { randomUUID } from "node:crypto";
import { CookieJar } from "../helpers/cookie-jar.js";
import { authCookie, serializeSignedCookie } from "../../src/core/cookies.js";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/core/password.js";
import { createAuthStore } from "../../src/core/store.js";
import { sessionCookies } from "../../src/core/session.js";
import { twoFactor } from "better-auth/plugins";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createAuthRouter } from "../../src/core/router.js";
import { trustedOriginsFor } from "../../src/core/origin.js";
import { createAuthContext } from "../../src/core/endpoint.js";
import { fakePrisma, type FakePrisma } from "../helpers/fake-prisma.js";
import { ACCOUNT_ENDPOINTS, createAccountContext } from "../../src/core/endpoints/index.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const APP = "http://polaris.fixture.test";
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const COOKIES = sessionCookies(POLICY);
const AT = new Date("2026-01-01T00:00:00.000Z");
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const CAROL = "33333333-3333-4333-8333-333333333333";
const PASSWORD = "Fixture-Password-1";

type Row = Record<string, unknown>;

function user(id: string, name: string, extra: Row = {}): Row {
    return {
        id,
        name,
        email: `${name.toLowerCase()}@example.test`,
        emailVerified: true,
        image: null,
        createdAt: AT,
        updatedAt: AT,
        twoFactorEnabled: false,
        isAdmin: false,
        username: name.toLowerCase(),
        ...extra
    };
}

let passwordHash = "";

function seed(): Partial<Record<string, Row[]>> {
    const in30Days = new Date(Date.now() + POLICY.expiresIn * 1000);
    const session = (n: number, userId: string, expiresAt: Date, createdAt = AT): Row => ({
        id: `44444444-4444-4444-8444-44444444444${n}`,
        token: `SeededSessionToken${"0".repeat(13)}${n}`,
        expiresAt,
        createdAt,
        updatedAt: createdAt,
        ipAddress: "203.0.113.7",
        userAgent: "Fixture",
        userId
    });
    return {
        user: [
            user(ALICE, "Alice", { isAdmin: true }),
            user(BOB, "Bob", { emailVerified: false }),
            user(CAROL, "Carol")
        ],
        account: [
            {
                id: "55555555-5555-4555-8555-555555555551",
                accountId: ALICE,
                providerId: "credential",
                userId: ALICE,
                password: passwordHash,
                createdAt: AT,
                updatedAt: AT
            },
            {
                id: "55555555-5555-4555-8555-555555555552",
                accountId: "gh-alice",
                providerId: "github",
                userId: ALICE,
                scope: "read:user, user:email",
                accessToken: "secret-access",
                refreshToken: "secret-refresh",
                createdAt: AT,
                updatedAt: AT
            },
            {
                id: "55555555-5555-4555-8555-555555555553",
                accountId: "gh-bob",
                providerId: "github",
                userId: BOB,
                createdAt: AT,
                updatedAt: AT
            },
            {
                id: "55555555-5555-4555-8555-555555555554",
                accountId: CAROL,
                providerId: "credential",
                userId: CAROL,
                password: passwordHash,
                createdAt: AT,
                updatedAt: AT
            }
        ],
        session: [
            session(1, ALICE, in30Days),
            session(2, CAROL, in30Days),
            session(3, BOB, new Date(Date.now() - 1000)),
            session(4, ALICE, new Date(Date.now() + 10 * 86_400_000))
        ],
        verification: [
            {
                id: "66666666-6666-4666-8666-666666666661",
                identifier: "reset-password:ResetTokenValid",
                value: BOB,
                expiresAt: new Date(Date.now() + 3_600_000),
                createdAt: AT,
                updatedAt: AT
            },
            {
                id: "66666666-6666-4666-8666-666666666662",
                identifier: "reset-password:ResetTokenExpired",
                value: BOB,
                expiresAt: new Date(Date.now() - 3_600_000),
                createdAt: AT,
                updatedAt: AT
            },
            {
                id: "66666666-6666-4666-8666-666666666663",
                identifier: "reset-password:ResetTokenNoUser",
                value: "99999999-9999-4999-8999-999999999999",
                expiresAt: new Date(Date.now() + 3_600_000),
                createdAt: AT,
                updatedAt: AT
            }
        ]
    };
}

interface Side {
    fake: FakePrisma;
    handle(request: Request): Promise<Response>;
}

function librarySide(): Side {
    const fake = fakePrisma(seed(), { lazyTables: true });
    const auth = betterAuth({
        secret: SECRET,
        baseURL: APP,
        database: prismaAdapter(fake.client as never, { provider: "postgresql" }),
        emailAndPassword: {
            enabled: true,
            disableSignUp: true,
            requireEmailVerification: false,
            minPasswordLength: 10
        },
        session: { expiresIn: POLICY.expiresIn, updateAge: POLICY.updateAge, freshAge: 0 },
        trustedOrigins: [APP],
        plugins: [twoFactor()],
        user: {
            additionalFields: {
                isAdmin: { type: "boolean", required: false, defaultValue: false, input: false },
                username: { type: "string", required: false, input: false }
            }
        },
        advanced: {
            cookiePrefix: "polaris",
            useSecureCookies: false,
            disableOriginCheck: false,
            database: { generateId: () => randomUUID() }
        },
        logger: { disabled: true }
    } as never);
    return { fake, handle: (request) => auth.handler(request) };
}

function ownSide(): Side {
    const fake = fakePrisma(seed(), { lazyTables: true });
    const store = createAuthStore(fake.client as never, { expiresIn: POLICY.expiresIn });
    const router = createAuthRouter({
        basePath: "/api/auth",
        endpoints: ACCOUNT_ENDPOINTS,
        skipOriginCheck: false,
        context: async (request) =>
            createAccountContext({
                secret: SECRET,
                baseURL: `${APP}/api/auth`,
                trustedOrigins: await trustedOriginsFor(APP, undefined, request),
                store,
                policy: POLICY,
                authCookies: COOKIES,
                createAuthCookie: authCookie
            }) as never
    });
    return { fake, handle: (request) => router.handle(request) };
}

// ------------------------------------------------------------------ scenarios

interface Step {
    method?: "GET" | "POST";
    path: string;
    body?: unknown;
    form?: string;
    headers?: Record<string, string>;
    cookies?: boolean;
    origin?: string | null;
}

/** `{token}` is the session token the last sign-in handed this side. */
function render(text: string, token: string | undefined): string {
    return text.replaceAll("{token}", token ?? "none");
}

/** The cookie header a browser holding seeded session `n` sends. */
function seededCookie(n: number): Record<string, string> {
    const token = `SeededSessionToken${"0".repeat(13)}${n}`;
    const line = serializeSignedCookie("polaris.session_token", token, SECRET, {});
    return { cookie: (line.split(";")[0] as string).trim() };
}

const SIGN_IN = (extra: Row = {}, email = "alice@example.test", password = PASSWORD): Step => ({
    method: "POST",
    path: "/sign-in/email",
    body: { email, password, ...extra }
});

const post = (path: string, body?: unknown, more: Partial<Step> = {}): Step => ({
    method: "POST",
    path,
    body,
    ...more
});
const get = (path: string, more: Partial<Step> = {}): Step => ({ method: "GET", path, ...more });

const SCENARIOS: Record<string, Step[]> = {
    "sign in, read, list and sign out": [
        get("/get-session"),
        SIGN_IN(),
        get("/get-session"),
        get("/get-session?disableRefresh=true"),
        post("/get-session"),
        get("/list-sessions"),
        post("/sign-out", {}),
        get("/get-session"),
        post("/sign-out"),
        post("/sign-out", { callbackURL: "/x" })
    ],
    "seeded sessions: live, renewing, ended": [
        get("/get-session", { headers: seededCookie(1) }),
        get("/get-session", { headers: seededCookie(4) }),
        get("/get-session", { headers: seededCookie(4) }),
        get("/get-session", { headers: seededCookie(3) }),
        get("/get-session", { headers: seededCookie(9) }),
        get("/list-sessions", { headers: seededCookie(1) }),
        post("/revoke-other-sessions", {}, { headers: seededCookie(1) }),
        get("/list-sessions", { headers: seededCookie(1) }),
        post("/revoke-session", { token: `SeededSessionToken${"0".repeat(13)}1` }, { headers: seededCookie(1) }),
        get("/get-session", { headers: seededCookie(1) }),
        post("/sign-out", {}, { headers: seededCookie(2) }),
        get("/get-session", { headers: seededCookie(2) }),
        get("/get-session", { headers: { cookie: "polaris.session_token=garbage" } }),
        get("/get-session", { headers: { cookie: "polaris.session_token=" } }),
        post("/sign-out", {}, { headers: { cookie: "polaris.session_token=garbage" } })
    ],
    "sign in refusals": [
        SIGN_IN({}, "nobody@example.test"),
        SIGN_IN({}, "alice@example.test", "wrong-password-1"),
        SIGN_IN({}, "bob@example.test"),
        SIGN_IN({}, "ALICE@Example.TEST"),
        SIGN_IN({}, "not-an-email"),
        SIGN_IN({}, "alice@example.test", "x".repeat(129)),
        post("/sign-in/email", { email: "alice@example.test" }),
        post("/sign-in/email", { password: PASSWORD }),
        post("/sign-in/email", { email: 5, password: [] }),
        post("/sign-in/email", "text"),
        post("/sign-in/email"),
        post("/sign-in/email", { email: "alice@example.test", password: PASSWORD, rememberMe: "no" }),
        post("/sign-in/email", { email: "alice@example.test", password: PASSWORD, callbackURL: 4 }),
        SIGN_IN({ callbackURL: "https://evil.test/x" }),
        SIGN_IN({ callbackURL: "//evil.test" }),
        SIGN_IN({}, "alice@example.test", PASSWORD, ),
        { ...SIGN_IN(), origin: "https://evil.test" },
        { ...SIGN_IN(), origin: null }
    ],
    "sign in options": [
        SIGN_IN({ rememberMe: false }),
        get("/get-session"),
        SIGN_IN({ callbackURL: "/dashboard" }),
        get("/get-session"),
        SIGN_IN({ callbackURL: `${APP}/home`, rememberMe: true }),
        {
            method: "POST",
            path: "/sign-in/email",
            form: `email=alice%40example.test&password=${PASSWORD}`
        },
        {
            method: "POST",
            path: "/sign-in/email",
            form: `email=alice%40example.test&password=${PASSWORD}&rememberMe=false`
        }
    ],
    "sign up is closed": [
        post("/sign-up/email", { name: "N", email: "n@example.test", password: "Some-Password-12" }),
        post("/sign-up/email", { email: "n@example.test" }),
        post("/sign-up/email", { name: "N", email: "bad", password: "x" }),
        post("/sign-up/email", { name: "N", email: "n@example.test", password: "" }),
        post("/sign-up/email", { name: 1, email: "n@example.test", password: "a", extra: true }),
        post("/sign-up/email", "x")
    ],
    "change password": [
        post("/change-password", { newPassword: "New-Password-12", currentPassword: PASSWORD }),
        SIGN_IN(),
        post("/change-password", { newPassword: "short", currentPassword: PASSWORD }),
        post("/change-password", { newPassword: "x".repeat(129), currentPassword: PASSWORD }),
        post("/change-password", { newPassword: "New-Password-12", currentPassword: "x".repeat(129) }),
        post("/change-password", { newPassword: "New-Password-12", currentPassword: "wrong-password-1" }),
        post("/change-password", { newPassword: "New-Password-12" }),
        post("/change-password", { newPassword: "New-Password-12", currentPassword: PASSWORD }),
        SIGN_IN({}, "alice@example.test", PASSWORD),
        SIGN_IN({}, "alice@example.test", "New-Password-12"),
        post("/change-password", {
            newPassword: "Another-Password-1",
            currentPassword: "New-Password-12",
            revokeOtherSessions: true
        }),
        get("/list-sessions"),
        get("/get-session")
    ],
    "verify password": [
        post("/verify-password", { password: PASSWORD }),
        SIGN_IN(),
        post("/verify-password", { password: PASSWORD }),
        post("/verify-password", { password: "wrong-password-1" }),
        post("/verify-password", { password: "x".repeat(129) }),
        post("/verify-password", {}),
        post("/verify-password", { password: 4 })
    ],
    "update user": [
        post("/update-user", { name: "Nobody" }),
        SIGN_IN(),
        post("/update-user", { name: "Alice Renamed" }),
        get("/get-session"),
        post("/update-user", { image: "https://example.test/a.png" }),
        post("/update-user", { name: "Both", image: "https://example.test/b.png" }),
        post("/update-user", {}),
        post("/update-user", { email: "other@example.test" }),
        post("/update-user", { isAdmin: true }),
        post("/update-user", { username: "taken" }),
        post("/update-user", { twoFactorEnabled: true }),
        post("/update-user", { isAdmin: false, name: "Keep" }),
        post("/update-user", { unknown: 1 }),
        post("/update-user", { name: 5 }),
        post("/update-user", "text"),
        post("/update-user", [1])
    ],
    "update session and closed doors": [
        post("/update-session", {}),
        SIGN_IN(),
        post("/update-session", {}),
        post("/update-session", { field: 1 }),
        post("/update-session", [1]),
        post("/delete-user", {}),
        post("/delete-user", { password: PASSWORD, token: "t", callbackURL: "/x" }),
        get("/delete-user/callback?token=abc"),
        get("/delete-user/callback"),
        get("/delete-user/callback?token=abc&callbackURL=https://evil.test"),
        post("/change-email", { newEmail: "new@example.test" }),
        post("/change-email", { newEmail: "bad" }),
        post("/change-email", {})
    ],
    "revoking sessions": [
        post("/revoke-session", { token: "SeededSessionToken00000000000001" }),
        SIGN_IN(),
        post("/revoke-session", { token: "SeededSessionToken00000000000002" }),
        post("/revoke-session", { token: "missing" }),
        post("/revoke-session", {}),
        get("/list-sessions"),
        post("/revoke-other-sessions", {}),
        get("/list-sessions"),
        SIGN_IN(),
        post("/revoke-session", { token: "{token}" }),
        get("/get-session"),
        SIGN_IN(),
        post("/revoke-sessions", {}),
        get("/get-session"),
        post("/revoke-sessions"),
        post("/revoke-other-sessions")
    ],
    "accounts": [
        get("/list-accounts"),
        SIGN_IN(),
        get("/list-accounts"),
        post("/unlink-account", { accountId: "missing" }),
        post("/unlink-account", {}),
        post("/get-access-token", { accountId: "55555555-5555-4555-8555-555555555552" }),
        post("/get-access-token", { accountId: "55555555-5555-4555-8555-555555555551" }),
        post("/get-access-token", { accountId: "nope" }),
        post("/get-access-token", { useAccountCookie: true }),
        post("/get-access-token", {}),
        post("/get-access-token", { accountId: "x", extra: 1 }),
        post("/get-access-token", { accountId: "x", useAccountCookie: true }),
        post("/refresh-token", { accountId: "55555555-5555-4555-8555-555555555552" }),
        post("/refresh-token", { accountId: "nope" }),
        post("/refresh-token", { accountId: "55555555-5555-4555-8555-555555555554" }),
        get("/account-info?accountId=55555555-5555-4555-8555-555555555552"),
        get("/account-info?accountId=nope"),
        get("/account-info"),
        get("/account-info?useAccountCookie=true"),
        post("/unlink-account", { accountId: "55555555-5555-4555-8555-555555555552" }),
        get("/list-accounts"),
        post("/unlink-account", { accountId: "55555555-5555-4555-8555-555555555551" }),
        get("/list-accounts")
    ],
    "account selection shapes": [
        post("/get-access-token", {}),
        post("/get-access-token", { accountId: 5 }),
        post("/get-access-token", { accountId: "x", userId: 5 }),
        post("/get-access-token", { useAccountCookie: false }),
        post("/get-access-token", { useAccountCookie: true, userId: "u" }),
        post("/get-access-token", { useAccountCookie: true, extra: 1 }),
        post("/get-access-token", { accountId: "x", useAccountCookie: true }),
        post("/get-access-token", { accountId: "x", extra: 1, more: 2 }),
        post("/get-access-token", "text"),
        post("/get-access-token", null),
        post("/get-access-token", [1]),
        get("/account-info?extra=1&accountId=x"),
        get("/account-info?userId=u"),
        get("/account-info?useAccountCookie=false"),
        get("/account-info?accountId=x&useAccountCookie=true")
    ],
    "accounts, signed out": [
        post("/get-access-token", { accountId: "x" }),
        post("/refresh-token", { accountId: "x" }),
        get("/account-info?accountId=x"),
        post("/unlink-account", { accountId: "x" }),
        post("/link-social", { provider: "github" })
    ],
    "identity providers": [
        post("/sign-in/social", { provider: "github" }),
        post("/sign-in/social", { provider: "nowhere", callbackURL: "/x" }),
        post("/sign-in/social", {}),
        post("/sign-in/social", { provider: 4 }),
        post("/sign-in/social", { provider: "github", callbackURL: "https://evil.test" }),
        post("/sign-in/social", { provider: "github", idToken: { token: "t" } }),
        SIGN_IN(),
        post("/link-social", { provider: "github" }),
        post("/link-social", {}),
        post("/link-social", { provider: "github", callbackURL: "https://evil.test" }),
        get("/callback/github"),
        get("/callback/github?state=abc&code=def"),
        get("/callback/github?code=def"),
        get("/callback/github?error=access_denied&state=s"),
        post("/callback/github", { code: "c", state: "s" }),
        post("/callback/github", { code: 4 }),
        { method: "POST", path: "/callback/github?x=1", form: "code=c&state=s&user=u" }
    ],
    "password reset": [
        post("/request-password-reset", { email: "alice@example.test" }),
        post("/request-password-reset", { email: "bad" }),
        post("/request-password-reset", { email: "alice@example.test", redirectTo: "https://evil.test" }),
        get("/reset-password/ResetTokenValid?callbackURL=/reset"),
        get("/reset-password/ResetTokenValid?callbackURL=https://polaris.fixture.test/reset?x=1"),
        get("/reset-password/ResetTokenExpired?callbackURL=/reset"),
        get("/reset-password/Unknown?callbackURL=/reset"),
        get("/reset-password/ResetTokenValid"),
        get("/reset-password/ResetTokenValid?callbackURL=https://evil.test"),
        post("/reset-password", { newPassword: "short", token: "ResetTokenValid" }),
        post("/reset-password", { newPassword: "x".repeat(129), token: "ResetTokenValid" }),
        post("/reset-password", { newPassword: "Reset-Password-12" }),
        post("/reset-password", { newPassword: "Reset-Password-12", token: "Unknown" }),
        post("/reset-password", { newPassword: "Reset-Password-12", token: "ResetTokenExpired" }),
        post("/reset-password", { newPassword: "Reset-Password-12", token: "ResetTokenNoUser" }),
        post("/reset-password?token=ResetTokenValid", { newPassword: "Reset-Password-12" }),
        post("/reset-password", { newPassword: "Reset-Password-12", token: "ResetTokenValid" }),
        SIGN_IN({}, "bob@example.test", "Reset-Password-12"),
        post("/reset-password", {})
    ],
    "verification": [
        post("/send-verification-email", { email: "bob@example.test" }),
        post("/send-verification-email", { email: "nobody@example.test", callbackURL: "/x" }),
        post("/send-verification-email", { email: "bad" }),
        post("/send-verification-email", {}),
        get("/verify-email?token=abc"),
        get("/verify-email?token=abc&callbackURL=/done"),
        get("/verify-email?token=abc&callbackURL=https://evil.test"),
        get("/verify-email"),
        get("/ok")
    ],
    "unauthenticated protected endpoints": [
        get("/list-sessions"),
        post("/revoke-session", { token: "x" }),
        post("/revoke-sessions", {}),
        post("/revoke-other-sessions", {}),
        post("/change-password", { newPassword: "New-Password-12", currentPassword: PASSWORD }),
        post("/verify-password", { password: PASSWORD }),
        post("/update-user", { name: "x" }),
        post("/update-session", {}),
        post("/delete-user", {}),
        post("/change-email", { newEmail: "n@example.test" }),
        get("/list-accounts")
    ],
    "routing": [
        get("/nope"),
        get("/sign-in/email"),
        post("/ok"),
        get("/get-session/"),
        get("/GET-SESSION"),
        post("/sign-in/email", undefined, { headers: { "content-type": "text/plain" } })
    ]
};

// ------------------------------------------------------------ normalized view

function namer() {
    const names = new Map<string, string>();
    const rename = (text: string, kind: string) => {
        if (!names.has(text)) names.set(text, `${kind}-${names.size}`);
        return names.get(text)!;
    };
    const SEEDED = new Set([ALICE, BOB, CAROL]);
    return (text: string): string =>
        text
            .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<date>")
            .replace(
                /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g,
                (id) => (SEEDED.has(id) || /^(44444444|55555555|66666666)/.test(id) ? id : rename(id, "uuid"))
            )
            .replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, (token) =>
                token.startsWith("SeededSession") ? token : rename(token, "token")
            );
}

function normalizeCookie(line: string): string {
    const [pair = "", ...attributes] = line.split(";");
    const equals = pair.indexOf("=");
    const value = pair.slice(equals + 1);
    return [
        `${pair.slice(0, equals)}=${value ? "<value>" : ""}`,
        ...attributes.map((attribute) => attribute.trim()).filter((a) => !/^expires=/i.test(a))
    ].join("; ");
}

async function run(side: Side, steps: Step[]) {
    const name = namer();
    const jar = new CookieJar();
    let token: string | undefined;
    const log: unknown[] = [];
    for (const step of steps) {
        const headers = new Headers(step.headers);
        const cookie = jar.header();
        if (cookie && step.cookies !== false && !headers.has("cookie")) headers.set("cookie", cookie);
        if (step.origin !== null && step.method !== "GET")
            headers.set("origin", step.origin ?? APP);
        let body: string | undefined;
        if (step.form !== undefined) {
            headers.set("content-type", "application/x-www-form-urlencoded");
            body = step.form;
        } else if (step.body !== undefined) {
            if (!headers.has("content-type")) headers.set("content-type", "application/json");
            body = typeof step.body === "string" && headers.get("content-type") !== "application/json"
                ? step.body
                : JSON.stringify(step.body);
        }
        const request = new Request(
            `${APP}/api/auth${render(step.path, token)}`,
            { method: step.method ?? "GET", headers, body: body === undefined ? undefined : render(body, token) }
        );
        const response = await side.handle(request);
        const text = await response.text();
        jar.apply(response);
        const parsed = (() => {
            try {
                return JSON.parse(text) as { token?: string };
            } catch {
                return null;
            }
        })();
        if (parsed && typeof parsed.token === "string" && /sign-in/.test(step.path)) token = parsed.token;
        log.push({
            step: `${step.method ?? "GET"} ${step.path}`,
            status: response.status,
            statusText: response.statusText,
            body: name(text),
            contentType: response.headers.get("content-type"),
            location: response.headers.get("location") ? name(response.headers.get("location")!) : null,
            cacheControl: response.headers.get("cache-control"),
            pragma: response.headers.get("pragma"),
            setCookie: response.headers.getSetCookie().map((line) => name(normalizeCookie(line)))
        });
    }
    const tables = Object.fromEntries(
        Object.entries(side.fake.tables)
            .filter(([table, rows]) => !table.startsWith("_") && (rows.length > 0 || table === "session"))
            .map(([table, rows]) => [
            table,
            rows.map((row) =>
                name(
                    JSON.stringify(
                        Object.fromEntries(
                            Object.entries(row)
                                .sort(([a], [b]) => a.localeCompare(b))
                                .map(([key, value]) => [
                                    key,
                                    key === "password" && value ? "<hash>" : value
                                ])
                        )
                    )
                )
            )
        ])
    );
    return { log, tables };
}

beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
});

describe("the account endpoints", () => {
    for (const [title, steps] of Object.entries(SCENARIOS)) {
        it(`answer "${title}" the same as the library`, async () => {
            const theirs = await run(librarySide(), steps);
            const ours = await run(ownSide(), steps);
            const differing = theirs.log.flatMap((entry, index) => {
                const other = ours.log[index] as Record<string, unknown> | undefined;
                const keys = Object.keys(entry as object).filter(
                    (key) =>
                        JSON.stringify((entry as Record<string, unknown>)[key]) !==
                        JSON.stringify(other?.[key])
                );
                return keys.length
                    ? [
                          {
                              index,
                              step: (entry as { step: string }).step,
                              ...Object.fromEntries(
                                  keys.map((key) => [
                                      key,
                                      { library: (entry as never)[key], own: other?.[key] }
                                  ])
                              )
                          }
                      ]
                    : [];
            });
            if (process.env.DUMP) {
                const brief = (log: unknown[]) =>
                    log.map((e) => {
                        const entry = e as Record<string, unknown>;
                        return `${entry.step} ${entry.status} ${String(entry.body).slice(0, 120)}`;
                    });
                console.log("DUMP", JSON.stringify({ theirs: brief(theirs.log), ours: brief(ours.log) }));
            }
            expect(differing).toEqual([]);
            expect(ours.log).toHaveLength(theirs.log.length);
            expect(ours.tables).toEqual(theirs.tables);
        }, 60_000);
    }
});

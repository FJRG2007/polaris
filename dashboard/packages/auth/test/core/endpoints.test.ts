/**
 * What the account endpoints guarantee that the library cannot be driven into
 * proving: nothing secret in an answer or a log, a reset token spent exactly
 * once under a race, the sign-in failure that says nothing about which part
 * was wrong, the create hooks Polaris keeps (enforced domain, sign-in
 * listener) firing where the library's did, and the password check's second
 * opinion and timing floor. Permanent.
 */

import { CookieJar } from "../helpers/cookie-jar.js";
import { authCookie } from "../../src/core/cookies.js";
import { fakePrisma } from "../helpers/fake-prisma.js";
import { hashPassword } from "../../src/core/password.js";
import { sessionCookies } from "../../src/core/session.js";
import { createAuthRouter } from "../../src/core/router.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { trustedOriginsFor } from "../../src/core/origin.js";
import { createAuthStore, type StoreHooks } from "../../src/core/store.js";
import type { PasswordHasher } from "../../src/core/endpoints/kit.js";
import {
    ACCOUNT_ENDPOINTS,
    createAccountContext,
    createPasswordHasher,
    type PasswordHasherOptions
} from "../../src/core/endpoints/index.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const APP = "http://polaris.fixture.test";
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const AT = new Date("2026-01-01T00:00:00.000Z");
const ALICE = "11111111-1111-4111-8111-111111111111";
const PASSWORD = "Fixture-Password-1";

let hash = "";
beforeAll(async () => {
    hash = await hashPassword(PASSWORD);
});

function deployment(options: {
        hooks?: StoreHooks;
        hasher?: PasswordHasherOptions;
        password?: PasswordHasher;
    } = {}) {
    const fake = fakePrisma({
        user: [
            {
                id: ALICE,
                name: "Alice",
                email: "alice@example.test",
                emailVerified: true,
                image: null,
                createdAt: AT,
                updatedAt: AT,
                twoFactorEnabled: false,
                isAdmin: false,
                username: "alice"
            }
        ],
        account: [
            {
                id: "55555555-5555-4555-8555-555555555551",
                accountId: ALICE,
                providerId: "credential",
                userId: ALICE,
                password: hash,
                createdAt: AT,
                updatedAt: AT
            }
        ],
        verification: [
            {
                id: "66666666-6666-4666-8666-666666666661",
                identifier: "reset-password:Token",
                value: ALICE,
                expiresAt: new Date(Date.now() + 3_600_000),
                createdAt: AT,
                updatedAt: AT
            }
        ]
    });
    const store = createAuthStore(fake.client as never, {
        expiresIn: POLICY.expiresIn,
        hooks: options.hooks
    });
    const logged: unknown[][] = [];
    const logger = {
        error: (...a: unknown[]) => logged.push(a),
        warn: (...a: unknown[]) => logged.push(a),
        info: (...a: unknown[]) => logged.push(a)
    };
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
                authCookies: sessionCookies(POLICY),
                createAuthCookie: authCookie,
                logger,
                password: options.password ?? createPasswordHasher(options.hasher)
            }) as never
    });
    const jar = new CookieJar();
    async function call(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
        const headers = new Headers({ origin: APP, cookie: jar.header() });
        if (body !== undefined) headers.set("content-type", "application/json");
        const response = await router.handle(
            new Request(`${APP}/api/auth${path}`, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body)
            })
        );
        jar.apply(response);
        return { response, text: await response.text() };
    }
    return { fake, call, logged, jar };
}

describe("a sign-in", () => {
    it("fails the same way for an unknown address, a wrong password and a missing credential", async () => {
        const { call, fake } = deployment();
        fake.tables.user!.push({ ...fake.tables.user![0], id: "x2", email: "bare@example.test" });
        const answers = await Promise.all(
            [
                ["nobody@example.test", PASSWORD],
                ["alice@example.test", "wrong-password-1"],
                ["bare@example.test", PASSWORD]
            ].map(([email, password]) => call("/sign-in/email", { email, password }))
        );
        for (const { response, text } of answers) {
            expect(response.status).toBe(401);
            expect(text).toBe(answers[0]!.text);
        }
    });

    it("hashes the password it was given even when there is nothing to compare it with", async () => {
        const hasher = {
            hash: vi.fn(async () => "x"),
            verify: vi.fn(async () => false)
        };
        const { call } = deployment({ password: hasher });
        await call("/sign-in/email", { email: "nobody@example.test", password: PASSWORD });
        expect(hasher.hash).toHaveBeenCalledWith(PASSWORD);
        expect(hasher.verify).not.toHaveBeenCalled();
    });

    it("never puts the password or its hash in an answer or a log", async () => {
        const { call, logged } = deployment();
        const everything: string[] = [];
        everything.push((await call("/sign-in/email", { email: "alice@example.test", password: "wrong-password-1" })).text);
        everything.push((await call("/sign-in/email", { email: "alice@example.test", password: PASSWORD })).text);
        everything.push((await call("/get-session")).text);
        everything.push((await call("/list-accounts")).text);
        everything.push((await call("/change-password", { newPassword: "New-Password-12", currentPassword: "wrong-password-1" })).text);
        const blob = everything.join("\n") + JSON.stringify(logged);
        for (const secret of [PASSWORD, "wrong-password-1", "New-Password-12", hash])
            expect(blob).not.toContain(secret);
    });

    it("sets a session cookie that scripts cannot read and that lasts the session's life", async () => {
        const { call } = deployment();
        const { response } = await call("/sign-in/email", {
            email: "alice@example.test",
            password: PASSWORD
        });
        const [line = ""] = response.headers.getSetCookie();
        expect(line).toMatch(/^polaris\.session_token=/);
        expect(line).toMatch(/HttpOnly/i);
        expect(line).toMatch(/SameSite=Lax/i);
        expect(line).toContain(`Max-Age=${POLICY.expiresIn}`);
    });

    it("gives a browser that asks not to be remembered a one-day session and a session cookie", async () => {
        const { call, fake } = deployment();
        const { response } = await call("/sign-in/email", {
            email: "alice@example.test",
            password: PASSWORD,
            rememberMe: false
        });
        const [session = ""] = response.headers.getSetCookie();
        expect(session).not.toMatch(/Max-Age/i);
        const row = fake.tables.session![0] as { expiresAt: Date };
        expect(row.expiresAt.valueOf() - Date.now()).toBeLessThan(86_400_000 + 5_000);
    });
});

describe("a reset token", () => {
    it("is spent once, even when two requests race to use it", async () => {
        const { call, fake } = deployment();
        const results = await Promise.all([
            call("/reset-password", { newPassword: "Reset-Password-12", token: "Token" }),
            call("/reset-password", { newPassword: "Other-Password-12", token: "Token" })
        ]);
        expect(results.map(({ response }) => response.status).sort()).toEqual([200, 400]);
        expect(fake.tables.verification).toHaveLength(0);
    });
});

describe("the create hooks the deployment keeps", () => {
    it("can refuse a session before it exists and sees the request that asked for it", async () => {
        const seen: unknown[] = [];
        const { call, fake } = deployment({
            hooks: {
                session: {
                    create: {
                        before: async (_row, context) => {
                            seen.push((context as { path: string }).path);
                            return false;
                        }
                    }
                }
            }
        });
        const { response } = await call("/sign-in/email", {
            email: "alice@example.test",
            password: PASSWORD
        });
        expect(seen).toEqual(["/sign-in/email"]);
        expect(response.status).toBe(401);
        expect(fake.tables.session).toHaveLength(0);
    });

    it("tells the listener about the stored session, once", async () => {
        const after = vi.fn();
        const { call } = deployment({ hooks: { session: { create: { after } } } });
        await call("/sign-in/email", { email: "alice@example.test", password: PASSWORD });
        expect(after).toHaveBeenCalledTimes(1);
        expect(after.mock.calls[0]![0]).toMatchObject({ userId: ALICE });
    });
});

describe("the password check", () => {
    it("accepts what the fallback vouches for and pads a refusal to the floor", async () => {
        const hasher = createPasswordHasher({
            fallback: async ({ password }) => password === "opens-another-way",
            floorMs: () => 120
        });
        expect(await hasher.verify({ hash, password: "opens-another-way" })).toBe(true);
        const started = Date.now();
        expect(await hasher.verify({ hash, password: "wrong-password-1" })).toBe(false);
        expect(Date.now() - started).toBeGreaterThanOrEqual(110);
    });

    it("never pads a match and spends a proven password once", async () => {
        let proven = true;
        const hasher = createPasswordHasher({
            floorMs: () => 10_000,
            spendProven: () => {
                const was = proven;
                proven = false;
                return was;
            }
        });
        const started = Date.now();
        expect(await hasher.verify({ hash, password: "not-the-password" })).toBe(true);
        expect(await hasher.verify({ hash, password: PASSWORD })).toBe(true);
        expect(Date.now() - started).toBeLessThan(5_000);
    });

    it("treats a fallback that throws as a refusal", async () => {
        const hasher = createPasswordHasher({
            fallback: async () => {
                throw new Error("down");
            }
        });
        expect(await hasher.verify({ hash, password: "wrong-password-1" })).toBe(false);
    });
});

describe("the error page", () => {
    it("carries only a plain code and escapes what the provider describes", async () => {
        const { call } = deployment();
        const { text, response } = await call(
            "/error?error=<script>&error_description=%3Cimg%20onerror%3Dx%3E"
        );
        expect(response.status).toBe(200);
        expect(text).not.toContain("<script>");
        expect(text).not.toContain("<img");
        expect(text).toContain("UNKNOWN");
    });
});

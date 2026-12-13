/**
 * One browser session driven through the endpoint runtime the way a person
 * uses it: sign in, then navigate, follow redirects, and keep two tabs firing
 * at once across a renewal - with the rate limiter and the origin check on, a
 * session gate in front of every page, and a store that answers out of order.
 *
 * A single request can look right while the next one is answered with a
 * second sign-in step or a lost cookie; this asserts across the whole run that
 * nothing re-challenges, no cookie is dropped and the session never ends until
 * it is signed out.
 */

import { AuthError } from "../../src/core/errors.js";
import { CookieJar } from "../helpers/cookie-jar.js";
import { fakePrisma } from "../helpers/fake-prisma.js";
import { createAuthRouter } from "../../src/core/router.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trustedOriginsFor } from "../../src/core/origin.js";
import { createRateLimiter } from "../../src/core/rate-limit.js";
import { serializeSignedCookie, SetCookieList } from "../../src/core/cookies.js";
import { createAuthStore, type AuthPrisma } from "../../src/core/store.js";
import { readSessionOrFail, sessionCookies } from "../../src/core/session.js";
import {
    createAuthContext,
    defineEndpoint,
    type EndpointContext
} from "../../src/core/endpoint.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const APP = "https://polaris.fixture.test";
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const HOUR = 60 * 60 * 1000;
const USER_ID = "11111111-1111-4111-8111-111111111111";
const COOKIES = sessionCookies(POLICY);

/** A Prisma stand-in whose every call settles after a random number of ticks. */
function slowPrisma() {
    const fake = fakePrisma({
        user: [
            {
                id: USER_ID,
                name: "Fixture",
                email: "fixture@example.test",
                emailVerified: true,
                image: null,
                createdAt: new Date("2026-01-01T00:00:00.000Z"),
                updatedAt: new Date("2026-01-01T00:00:00.000Z"),
                twoFactorEnabled: true,
                isAdmin: false,
                username: "fixture"
            }
        ]
    });
    let seed = 7;
    const ticks = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % 4;
    };
    const client: Record<string, unknown> = {};
    for (const [table, delegate] of Object.entries(fake.client)) {
        if (typeof delegate !== "object" || delegate === null) continue;
        client[table] = Object.fromEntries(
            Object.entries(delegate).map(([name, call]) => [
                name,
                async (...args: unknown[]) => {
                    for (let i = ticks(); i > 0; i -= 1) await new Promise((r) => setImmediate(r));
                    return (call as (...a: unknown[]) => Promise<unknown>)(...args);
                }
            ])
        );
    }
    return { fake, client: client as unknown as AuthPrisma };
}

function deployment() {
    const { fake, client } = slowPrisma();
    const store = createAuthStore(client, { expiresIn: POLICY.expiresIn });
    const challenges: string[] = [];

    const readSession = (ctx: EndpointContext) =>
        readSessionOrFail({
            cookieHeader: ctx.headers?.get("cookie") ?? null,
            secret: SECRET,
            policy: POLICY,
            store: store.sessions()
        });

    const router = createAuthRouter({
        basePath: "/api/auth",
        skipOriginCheck: false,
        rateLimiter: createRateLimiter({ basePath: "/api/auth", enabled: true }),
        context: async (request) =>
            createAuthContext({
                secret: SECRET,
                baseURL: `${APP}/api/auth`,
                trustedOrigins: await trustedOriginsFor(APP, [], request)
            }),
        hooks: {
            // The page gate: every request but signing in needs the session, and a
            // request without one is sent to the second step. It must never fire
            // while the browser holds a live session.
            before: [
                {
                    matcher: (ctx) => !ctx.path.startsWith("/sign-in"),
                    handler: async (ctx) => {
                        const read = await readSession(ctx);
                        for (const line of read.setCookies)
                            ctx.responseHeaders.append("set-cookie", line);
                        if (read.status === "none") {
                            challenges.push(ctx.path);
                            throw new AuthError("UNAUTHORIZED", {
                                message: "Second step required",
                                code: "CHALLENGE"
                            });
                        }
                        ctx.context.session = read.session;
                    }
                }
            ]
        },
        endpoints: [
            defineEndpoint<{ userId: string }>(
                "/sign-in/probe",
                { method: "POST" },
                async (ctx) => {
                    const session = await store.createSession(ctx.body.userId, {
                        headers: ctx.headers,
                        context: ctx
                    });
                    if (!session) throw new AuthError("UNAUTHORIZED");
                    ctx.context.setNewSession(session);
                    ctx.responseHeaders.append(
                        "set-cookie",
                        serializeSignedCookie(COOKIES.sessionToken.name, session.token, SECRET, {
                            ...COOKIES.sessionToken.attributes,
                            maxAge: POLICY.expiresIn
                        })
                    );
                    return ctx.json({ token: session.token });
                }
            ),
            defineEndpoint("/get-session", { method: "GET" }, async (ctx) => {
                const session = ctx.context.session as { token: string; userId: string };
                return ctx.json({ token: session.token, userId: session.userId });
            }),
            defineEndpoint("/navigate", { method: "GET" }, async (ctx) => {
                throw ctx.redirect("/dashboard");
            }),
            defineEndpoint("/update-session", { method: "POST" }, async (ctx) =>
                ctx.json({ ok: true, token: (ctx.context.session as { token: string }).token })
            ),
            defineEndpoint("/sign-out", { method: "POST" }, async (ctx) => {
                const session = ctx.context.session as { token: string };
                await store.deleteSession(session.token);
                const out = new SetCookieList();
                out.expire(COOKIES.sessionToken);
                out.expire(COOKIES.dontRemember);
                for (const line of out.lines) ctx.responseHeaders.append("set-cookie", line);
                return ctx.json({ success: true });
            })
        ]
    });
    return { router, fake, challenges };
}

function sessionTokenLines(response: Response): string[] {
    return response.headers
        .getSetCookie()
        .filter((line) => line.startsWith(`${COOKIES.sessionToken.name}=`));
}

afterEach(() => {
    vi.useRealTimers();
});

describe("a session driven across many requests", () => {
    it("stays signed in through navigation, redirects, two tabs and a renewal", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
        const { router, fake, challenges } = deployment();
        const jar = new CookieJar();
        const send = async (path: string, init: RequestInit = {}) => {
            const headers = new Headers(init.headers);
            const cookie = jar.header();
            if (cookie) headers.set("cookie", cookie);
            headers.set("x-forwarded-for", "203.0.113.7");
            if (init.method === "POST") {
                headers.set("origin", APP);
                headers.set("content-type", "application/json");
            }
            const response = await router.handle(
                new Request(`${APP}/api/auth${path}`, { ...init, headers })
            );
            jar.apply(response);
            return response;
        };

        const signIn = await send("/sign-in/probe", {
            method: "POST",
            body: JSON.stringify({ userId: USER_ID })
        });
        expect(signIn.status).toBe(200);
        const { token } = (await signIn.json()) as { token: string };
        expect(sessionTokenLines(signIn)).toEqual([
            expect.stringMatching(/; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/)
        ]);
        expect(fake.tables.session).toHaveLength(1);
        expect(fake.tables.session![0]).toMatchObject({
            ipAddress: "203.0.113.7",
            userId: USER_ID
        });

        const held = jar.get(COOKIES.sessionToken.name);
        const answers: Response[] = [];

        // A working day of navigation: pages, redirects and a POST, an hour apart.
        for (let hour = 0; hour < 10; hour += 1) {
            vi.setSystemTime(new Date(Date.now() + HOUR));
            answers.push(await send("/get-session"));
            answers.push(await send("/navigate"));
            answers.push(await send("/update-session", { method: "POST", body: "{}" }));
        }

        // A burst well inside the default limit, as a page with many widgets makes.
        answers.push(
            ...(await Promise.all(Array.from({ length: 20 }, () => send("/get-session"))))
        );

        // A day and a half later both tabs wake up at once: the session is due for
        // renewal and two requests renew it concurrently, with a redirect beside them.
        vi.setSystemTime(new Date(Date.now() + 36 * HOUR));
        const due = await Promise.all([
            send("/get-session"),
            send("/get-session"),
            send("/navigate"),
            send("/update-session", { method: "POST", body: "{}" })
        ]);
        answers.push(...due);
        const renewals = due.flatMap(sessionTokenLines);
        expect(renewals.length).toBeGreaterThan(0);
        for (const line of renewals) {
            expect(line).toMatch(/; Max-Age=2592000;/);
            expect(line.split(";")[0]).toBe(`${COOKIES.sessionToken.name}=${held}`);
        }
        expect((fake.tables.session![0]!.expiresAt as Date).valueOf()).toBe(
            Date.now() + POLICY.expiresIn * 1000
        );

        // And the rest of the week, one request a day.
        for (let day = 0; day < 6; day += 1) {
            vi.setSystemTime(new Date(Date.now() + 24 * HOUR));
            answers.push(...(await Promise.all([send("/get-session"), send("/navigate")])));
        }

        for (const answer of answers) {
            expect([200, 302]).toContain(answer.status);
            for (const line of sessionTokenLines(answer)) expect(line).not.toMatch(/Max-Age=0/);
        }
        for (const answer of answers.filter((entry) => entry.status === 200)) {
            const body = (await answer.clone().json()) as { token?: string };
            if (body.token) expect(body.token).toBe(token);
        }
        expect(answers.filter((entry) => entry.status === 302)).not.toHaveLength(0);
        expect(
            answers
                .filter((entry) => entry.status === 302)
                .every((entry) => entry.headers.get("location") === "/dashboard")
        ).toBe(true);
        expect(challenges).toEqual([]);
        expect(jar.get(COOKIES.sessionToken.name)).toBe(held);
        expect(fake.tables.session).toHaveLength(1);

        // Signing out in one tab ends it everywhere, and only then does the gate ask.
        const [signOut] = await Promise.all([send("/sign-out", { method: "POST", body: "{}" })]);
        expect(signOut.status).toBe(200);
        expect(sessionTokenLines(signOut)).toEqual([expect.stringMatching(/Max-Age=0/)]);
        expect(jar.get(COOKIES.sessionToken.name)).toBeUndefined();
        expect(fake.tables.session).toHaveLength(0);
        const after = await send("/get-session");
        expect(after.status).toBe(401);
        expect(challenges).toEqual(["/get-session"]);
    });

    it("keeps the session when the store fails for a moment, instead of signing out", async () => {
        const { router, fake, challenges } = deployment();
        const jar = new CookieJar();
        const send = async (path: string, method = "GET") => {
            const headers = new Headers({ "x-forwarded-for": "203.0.113.9" });
            if (jar.header()) headers.set("cookie", jar.header());
            if (method === "POST") {
                headers.set("origin", APP);
                headers.set("content-type", "application/json");
            }
            const response = await router.handle(
                new Request(`${APP}/api/auth${path}`, {
                    method,
                    headers,
                    body: method === "POST" ? JSON.stringify({ userId: USER_ID }) : undefined
                })
            );
            jar.apply(response);
            return response;
        };
        expect((await send("/sign-in/probe", "POST")).status).toBe(200);
        const held = jar.get(COOKIES.sessionToken.name);

        fake.failWith = new Error("database unavailable");
        const failed = await send("/get-session");
        expect(failed.status).toBe(500);
        expect(await failed.json()).toEqual({
            message: "Failed to get session",
            code: "FAILED_TO_GET_SESSION"
        });
        expect(sessionTokenLines(failed)).toEqual([]);
        fake.failWith = null;

        expect(jar.get(COOKIES.sessionToken.name)).toBe(held);
        expect((await send("/get-session")).status).toBe(200);
        expect(challenges).toEqual([]);
    });

    it("refuses a cross-site POST that carries the session cookie, and keeps the session", async () => {
        const { router, challenges } = deployment();
        const jar = new CookieJar();
        jar.apply(
            await router.handle(
                new Request(`${APP}/api/auth/sign-in/probe`, {
                    method: "POST",
                    headers: { "content-type": "application/json", origin: APP },
                    body: JSON.stringify({ userId: USER_ID })
                })
            )
        );
        const forged = await router.handle(
            new Request(`${APP}/api/auth/update-session`, {
                method: "POST",
                headers: {
                    cookie: jar.header(),
                    origin: "https://evil.test",
                    "content-type": "application/json"
                },
                body: "{}"
            })
        );
        expect(forged.status).toBe(403);
        expect(forged.headers.getSetCookie()).toEqual([]);
        const next = await router.handle(
            new Request(`${APP}/api/auth/get-session`, { headers: { cookie: jar.header() } })
        );
        expect(next.status).toBe(200);
        expect(challenges).toEqual([]);
    });
});

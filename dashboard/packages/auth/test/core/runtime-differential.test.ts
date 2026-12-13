/**
 * Polaris's own endpoint runtime side by side with the library it replaces, on
 * generated requests: routing, body and query reading, the hook pipeline,
 * errors, the origin check, the rate limiter and the session-read error
 * mapping must answer every request with the same status, status text, body,
 * headers and Set-Cookie lines. Deleted with the library
 * (docs/own-auth-migration.md, phase 8).
 */

import { z } from "zod";
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { twoFactor, magicLink, deviceAuthorization } from "better-auth/plugins";
import {
    APIError,
    createAuthEndpoint,
    createAuthMiddleware,
    formCsrfMiddleware,
    originCheck
} from "better-auth/api";
import { AuthError } from "../../src/core/errors.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serializeSignedCookie } from "../../src/core/cookies.js";
import { createAuthRouter, type Hook } from "../../src/core/router.js";
import { readSessionOrFail, type SessionStore } from "../../src/core/session.js";
import { checkCallbacks, checkFormOrigin, trustedOriginsFor } from "../../src/core/origin.js";
import {
    createAuthContext,
    defineEndpoint,
    type EndpointContext,
    type Middleware
} from "../../src/core/endpoint.js";
import {
    createRateLimiter,
    EMAILED_LINK_RULE,
    qrSignInRule,
    RATE_LIMIT_ON_BY_DEFAULT,
    SECOND_FACTOR_RULE
} from "../../src/core/rate-limit.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const APP = "http://polaris.fixture.test";
const CONFIGURED = [
    "https://polaris.example.test",
    "http://polaris.local",
    "https://polaris.local",
    "https://*.wild.example.test",
    "http://127.0.0.1"
];
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };

/** A deterministic generator, so a failure names the seed that reproduces it. */
function generator(seed: number) {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (max: number) => Math.floor(next() * max);
    const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
    return { next, int, pick, chance: (p: number) => next() < p };
}

const echoBody = z.object({ name: z.string().min(2), count: z.number().optional() });
const failBody = z.object({
    status: z.string(),
    code: z.string().optional(),
    message: z.string().optional(),
    cookie: z.boolean().optional(),
    redirect: z.string().optional(),
    crash: z.boolean().optional()
});
const itemQuery = z.object({ page: z.string().optional() }).optional();

// ---------------------------------------------------------------- the library

function libraryProbe() {
    const useMiddleware = createAuthMiddleware(async (ctx) => {
        ctx.setCookie("polaris.use", "1", { path: "/" });
        return { fromUse: `use:${String((ctx.body as { name?: string })?.name)}` };
    });
    return {
        id: "fixture-runtime-probe",
        endpoints: {
            probeEcho: createAuthEndpoint(
                "/probe/echo",
                { method: "POST", body: echoBody },
                async (ctx) => {
                    ctx.setCookie("polaris.echo", ctx.body.name, { maxAge: 60, path: "/" });
                    await ctx.setSignedCookie("polaris.signed", ctx.body.name, SECRET, {
                        httpOnly: true
                    });
                    return ctx.json({
                        body: ctx.body,
                        query: ctx.query ?? null,
                        added: ctx.headers?.get("x-added") ?? null,
                        signed: await ctx.getSignedCookie("polaris.signed", SECRET),
                        plain: ctx.getCookie("polaris.plain"),
                        path: ctx.path
                    });
                }
            ),
            probeItem: createAuthEndpoint(
                "/probe/item/:id",
                { method: "GET", query: itemQuery },
                async (ctx) => ctx.json({ params: { ...ctx.params }, query: ctx.query ?? null })
            ),
            probeFail: createAuthEndpoint(
                "/probe/fail",
                { method: "POST", body: failBody },
                async (ctx) => {
                    if (ctx.body.cookie) ctx.setCookie("polaris.partial", "1", { path: "/" });
                    if (ctx.body.crash) throw new Error("boom");
                    if (ctx.body.redirect) throw ctx.redirect(ctx.body.redirect);
                    const status = ctx.body.status as "BAD_REQUEST";
                    throw new APIError(
                        /^\d+$/.test(status) ? (Number(status) as never) : status,
                        ctx.body.code || ctx.body.message
                            ? { code: ctx.body.code, message: ctx.body.message }
                            : undefined
                    );
                }
            ),
            probeStatus: createAuthEndpoint(
                "/probe/status",
                { method: "GET", metadata: { noStore: true } },
                async (ctx) => {
                    ctx.setStatus(201);
                    ctx.setHeader("x-probe", "1");
                    return ctx.json({ ok: true });
                }
            ),
            probeText: createAuthEndpoint(
                "/probe/text",
                { method: ["GET", "POST"] },
                async (ctx) =>
                    ctx.query?.kind === "null"
                        ? null
                        : ctx.query?.kind === "none"
                          ? undefined
                          : "hello"
            ),
            probeUse: createAuthEndpoint(
                "/probe/use",
                { method: "POST", body: echoBody, use: [useMiddleware] },
                async (ctx) => ctx.json({ fromUse: (ctx.context as { fromUse?: string }).fromUse })
            ),
            probeCallback: createAuthEndpoint(
                "/probe/callback",
                {
                    method: "POST",
                    use: [originCheck((ctx) => (ctx.body as { target?: unknown })?.target)]
                },
                async (ctx) => ctx.json({ ok: true })
            ),
            probeForm: createAuthEndpoint(
                "/probe/form",
                { method: "POST", use: [formCsrfMiddleware] },
                async (ctx) => ctx.json({ ok: true })
            )
        },
        hooks: {
            before: [
                {
                    matcher: (ctx: { headers?: Headers }) =>
                        ctx.headers?.get("x-before") === "context",
                    handler: createAuthMiddleware(async (ctx) => {
                        ctx.setCookie("polaris.before", "1", { path: "/" });
                        return {
                            context: {
                                body: { ...(ctx.body as object), name: "from-hook" },
                                headers: new Headers({ "x-added": "1" })
                            }
                        };
                    })
                },
                {
                    matcher: (ctx: { headers?: Headers }) =>
                        ctx.headers?.get("x-before") === "answer",
                    handler: createAuthMiddleware(async (ctx) => {
                        ctx.setCookie("polaris.before", "2", { path: "/" });
                        return ctx.json({ answered: true, path: ctx.path });
                    })
                },
                {
                    matcher: (ctx: { headers?: Headers }) =>
                        ctx.headers?.get("x-before") === "throw",
                    handler: createAuthMiddleware(async (ctx) => {
                        ctx.setCookie("polaris.before", "3", { path: "/" });
                        throw new APIError("FORBIDDEN", { message: "nope", code: "NOPE" });
                    })
                },
                {
                    matcher: (ctx: { headers?: Headers }) => {
                        if (ctx.headers?.get("x-before") === "matcher") throw new Error("matcher");
                        return false;
                    },
                    handler: createAuthMiddleware(async () => undefined)
                }
            ],
            after: [
                {
                    matcher: (ctx: { headers?: Headers }) =>
                        ctx.headers?.get("x-after") === "replace",
                    handler: createAuthMiddleware(async (ctx) => {
                        const returned = ctx.context.returned;
                        return ctx.json({
                            replaced: true,
                            sawError: returned instanceof Error,
                            path: ctx.path
                        });
                    })
                },
                {
                    matcher: (ctx: { headers?: Headers }) =>
                        ctx.headers?.get("x-after") === "throw",
                    handler: createAuthMiddleware(async (ctx) => {
                        ctx.setCookie("polaris.after", "thrown", { path: "/" });
                        throw new APIError("BAD_REQUEST", { message: "after", code: "AFTER" });
                    })
                }
            ]
        }
    };
}

const userAfterHook = createAuthMiddleware(async (ctx) => {
    if (ctx.headers?.get("x-after") === "cookie") {
        ctx.setCookie("polaris.after", ctx.path.replace(/\W/g, "_"), { maxAge: 5 });
    }
});

type Db = Record<string, Record<string, unknown>[]>;

function libraryAuth(db: Db, extra: Record<string, unknown> = {}) {
    return betterAuth({
        secret: SECRET,
        baseURL: APP,
        database: memoryAdapter(db),
        emailAndPassword: { enabled: true },
        session: { expiresIn: POLICY.expiresIn, updateAge: POLICY.updateAge, freshAge: 0 },
        trustedOrigins: async () => CONFIGURED,
        plugins: [libraryProbe()],
        hooks: { after: userAfterHook },
        advanced: {
            cookiePrefix: "polaris",
            useSecureCookies: false,
            disableOriginCheck: false,
            database: { generateId: () => randomUUID() }
        },
        logger: { disabled: true },
        ...extra
    } as never);
}

// ------------------------------------------------------------------- our side

const ownUse: Middleware = async (ctx) => {
    ctx.setCookie("polaris.use", "1", { path: "/" });
    return { fromUse: `use:${String((ctx.body as { name?: string })?.name)}` };
};

const ownEndpoints = [
    defineEndpoint<z.infer<typeof echoBody>>(
        "/probe/echo",
        { method: "POST", body: echoBody },
        async (ctx) => {
            ctx.setCookie("polaris.echo", ctx.body.name, { maxAge: 60, path: "/" });
            await ctx.setSignedCookie("polaris.signed", ctx.body.name, SECRET, { httpOnly: true });
            return ctx.json({
                body: ctx.body,
                query: ctx.query ?? null,
                added: ctx.headers?.get("x-added") ?? null,
                signed: await ctx.getSignedCookie("polaris.signed", SECRET),
                plain: ctx.getCookie("polaris.plain"),
                path: ctx.path
            });
        }
    ),
    defineEndpoint("/probe/item/:id", { method: "GET", query: itemQuery }, async (ctx) =>
        ctx.json({ params: { ...ctx.params }, query: ctx.query ?? null })
    ),
    defineEndpoint<z.infer<typeof failBody>>(
        "/probe/fail",
        { method: "POST", body: failBody },
        async (ctx) => {
            if (ctx.body.cookie) ctx.setCookie("polaris.partial", "1", { path: "/" });
            if (ctx.body.crash) throw new Error("boom");
            if (ctx.body.redirect) throw ctx.redirect(ctx.body.redirect);
            const status = ctx.body.status;
            throw new AuthError(
                /^\d+$/.test(status) ? Number(status) : (status as "BAD_REQUEST"),
                ctx.body.code || ctx.body.message
                    ? { code: ctx.body.code, message: ctx.body.message }
                    : undefined
            );
        }
    ),
    defineEndpoint("/probe/status", { method: "GET", metadata: { noStore: true } }, async (ctx) => {
        ctx.setStatus(201);
        ctx.setHeader("x-probe", "1");
        return ctx.json({ ok: true });
    }),
    defineEndpoint("/probe/text", { method: ["GET", "POST"] }, async (ctx) =>
        ctx.query?.kind === "null" ? null : ctx.query?.kind === "none" ? undefined : "hello"
    ),
    defineEndpoint("/probe/use", { method: "POST", body: echoBody, use: [ownUse] }, async (ctx) =>
        ctx.json({ fromUse: ctx.context.fromUse })
    ),
    defineEndpoint(
        "/probe/callback",
        {
            method: "POST",
            use: [
                (ctx: EndpointContext) =>
                    checkCallbacks(
                        {
                            request: ctx.request,
                            trustedOrigins: ctx.context.trustedOrigins,
                            skip: false
                        },
                        (ctx.body as { target?: unknown })?.target
                    )
            ]
        },
        async (ctx) => ctx.json({ ok: true })
    ),
    defineEndpoint(
        "/probe/form",
        {
            method: "POST",
            use: [
                (ctx: EndpointContext) =>
                    checkFormOrigin({
                        request: ctx.request,
                        trustedOrigins: ctx.context.trustedOrigins,
                        skip: false
                    })
            ]
        },
        async (ctx) => ctx.json({ ok: true })
    )
];

const header = (ctx: { headers: Headers | undefined }, name: string) => ctx.headers?.get(name);

const ownHooks: { before: Hook[]; after: Hook[] } = {
    before: [
        {
            matcher: (ctx) => header(ctx, "x-before") === "context",
            handler: async (ctx) => {
                ctx.setCookie("polaris.before", "1", { path: "/" });
                return {
                    context: {
                        body: { ...(ctx.body as object), name: "from-hook" },
                        headers: new Headers({ "x-added": "1" })
                    }
                };
            }
        },
        {
            matcher: (ctx) => header(ctx, "x-before") === "answer",
            handler: async (ctx) => {
                ctx.setCookie("polaris.before", "2", { path: "/" });
                return ctx.json({ answered: true, path: ctx.path });
            }
        },
        {
            matcher: (ctx) => header(ctx, "x-before") === "throw",
            handler: async (ctx) => {
                ctx.setCookie("polaris.before", "3", { path: "/" });
                throw new AuthError("FORBIDDEN", { message: "nope", code: "NOPE" });
            }
        },
        {
            matcher: (ctx) => {
                if (header(ctx, "x-before") === "matcher") throw new Error("matcher");
                return false;
            },
            handler: async () => undefined
        }
    ],
    after: [
        {
            matcher: () => true,
            handler: async (ctx) => {
                if (ctx.headers?.get("x-after") === "cookie") {
                    ctx.setCookie("polaris.after", ctx.path.replace(/\W/g, "_"), { maxAge: 5 });
                }
            }
        },
        {
            matcher: (ctx) => header(ctx, "x-after") === "replace",
            handler: async (ctx) =>
                ctx.json({
                    replaced: true,
                    sawError: ctx.context.returned instanceof Error,
                    path: ctx.path
                })
        },
        {
            matcher: (ctx) => header(ctx, "x-after") === "throw",
            handler: async (ctx) => {
                ctx.setCookie("polaris.after", "thrown", { path: "/" });
                throw new AuthError("BAD_REQUEST", { message: "after", code: "AFTER" });
            }
        }
    ]
};

function ownRouter(rateLimiter?: ReturnType<typeof createRateLimiter>) {
    return createAuthRouter({
        basePath: "/api/auth",
        endpoints: ownEndpoints,
        hooks: ownHooks,
        skipOriginCheck: false,
        rateLimiter,
        context: async (request) =>
            createAuthContext({
                secret: SECRET,
                baseURL: `${APP}/api/auth`,
                trustedOrigins: await trustedOriginsFor(APP, async () => CONFIGURED, request)
            })
    });
}

// ------------------------------------------------------------------ comparing

async function snapshot(response: Response) {
    return {
        status: response.status,
        statusText: response.statusText,
        body: await response.text(),
        contentType: response.headers.get("content-type"),
        location: response.headers.get("location"),
        retryAfter: response.headers.get("x-retry-after"),
        cacheControl: response.headers.get("cache-control"),
        pragma: response.headers.get("pragma"),
        probe: response.headers.get("x-probe"),
        setCookie: response.headers.getSetCookie()
    };
}

const ORIGINS = [
    null,
    APP,
    `${APP}/somewhere`,
    "https://polaris.example.test",
    "http://polaris.example.test",
    "https://a.wild.example.test",
    "https://evil.test",
    "null",
    "http://127.0.0.1",
    "http://127.0.0.1:8080",
    "not a url"
];
const CALLBACKS: unknown[] = [
    undefined,
    "/dashboard",
    "//evil.test/x",
    "/\\evil",
    "/a%2Fb",
    "https://polaris.example.test/next",
    "https://evil.test/next",
    "https://x.wild.example.test/ok",
    "myapp://callback",
    42,
    ["/a"],
    ""
];
const PATHS = [
    "/api/auth/probe/echo",
    "/api/auth/probe/echo/",
    "/api/auth//probe/echo",
    "/api/auth/probe/item/abc",
    "/api/auth/probe/item/a%2Fb",
    "/api/auth/probe/item/",
    "/api/auth/probe/item",
    "/api/auth/probe/item/abc/def",
    "/api/auth/probe/fail",
    "/api/auth/probe/status",
    "/api/auth/probe/text",
    "/api/auth/probe/use",
    "/api/auth/probe/callback",
    "/api/auth/probe/form",
    "/api/auth/PROBE/echo",
    "/api/auth/unknown",
    "/api/auth",
    "/api/auth/",
    "/api/other/probe/echo",
    "/probe/echo"
];

function generatedRequest(random: ReturnType<typeof generator>): Request {
    const path = random.pick(PATHS);
    const method =
        path.endsWith("/fail") && random.chance(0.7)
            ? "POST"
            : random.pick(["GET", "POST", "POST", "POST", "PUT", "HEAD", "OPTIONS"]);
    const query = new URLSearchParams();
    if (random.chance(0.3)) query.append("page", random.pick(["1", "two", ""]));
    if (random.chance(0.15)) query.append("page", "again");
    if (random.chance(0.2)) query.append("kind", random.pick(["null", "none", "text"]));
    const queryCallback = random.chance(0.15) ? random.pick(CALLBACKS) : undefined;
    if (typeof queryCallback === "string") query.append("callbackURL", queryCallback);
    const url = `${APP}${path}${query.size ? `?${query}` : ""}`;

    const headers = new Headers();
    const origin = random.pick(ORIGINS);
    if (origin && random.chance(0.8)) headers.set("origin", origin);
    else if (origin && random.chance(0.5)) headers.set("referer", origin);
    if (random.chance(0.15))
        headers.set("sec-fetch-site", random.pick(["same-origin", "cross-site", "none"]));
    if (random.chance(0.15)) headers.set("sec-fetch-mode", random.pick(["navigate", "cors"]));
    if (random.chance(0.05)) headers.set("sec-fetch-dest", "document");
    if (random.chance(0.5)) {
        const signed = serializeSignedCookie(
            "polaris.signed",
            random.pick(["v", "value"]),
            SECRET
        ).split(";")[0];
        headers.set(
            "cookie",
            random.pick([
                "polaris.plain=hello",
                signed!,
                `${signed}; polaris.plain=x`,
                "polaris.signed=tampered.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
                "polaris.plain=",
                "a=b"
            ])
        );
    }
    if (random.chance(0.3))
        headers.set("x-before", random.pick(["context", "answer", "throw", "matcher"]));
    if (random.chance(0.3)) headers.set("x-after", random.pick(["cookie", "replace", "throw"]));

    let body: string | undefined;
    if (method !== "GET" && method !== "HEAD" && random.chance(0.85)) {
        const kind = random.int(10);
        const object: Record<string, unknown> = {};
        if (path.includes("fail")) {
            object.status = random.pick([
                "BAD_REQUEST",
                "UNAUTHORIZED",
                "NOT_FOUND",
                "TOO_MANY_REQUESTS",
                "INTERNAL_SERVER_ERROR",
                "418",
                "FOUND"
            ]);
            if (random.chance(0.6)) object.code = random.pick(["SOME_CODE", ""]);
            if (random.chance(0.6)) object.message = random.pick(["Something", ""]);
            if (random.chance(0.5)) object.cookie = true;
            if (random.chance(0.15)) object.crash = true;
            if (random.chance(0.2)) object.redirect = random.pick(["/next", "https://evil.test/"]);
        } else {
            if (random.chance(0.85)) object.name = random.pick(["ab", "x", "polaris", 7]);
            if (random.chance(0.3)) object.count = random.pick([1, "1"]);
            if (random.chance(0.3)) object.extra = "kept?";
        }
        for (const field of [
            "callbackURL",
            "redirectTo",
            "errorCallbackURL",
            "newUserCallbackURL",
            "target"
        ]) {
            if (random.chance(0.12)) object[field] = random.pick(CALLBACKS);
        }
        if (kind === 0) body = "{not json";
        else if (kind === 1) body = "";
        else body = JSON.stringify(object);
        const type = random.pick([
            "application/json",
            "application/json",
            "application/json",
            "application/json",
            "application/json; charset=utf-8",
            "Application/JSON",
            "text/plain",
            "application/x-www-form-urlencoded",
            "application/vnd.api+json",
            null
        ]);
        if (type) headers.set("content-type", type);
    }
    return new Request(url, { method, headers, body });
}

afterEach(() => {
    vi.useRealTimers();
});

describe("the endpoint runtime", () => {
    it("answers every generated request the same as the library", async () => {
        const auth = libraryAuth({ user: [], session: [], account: [], verification: [] });
        const ours = ownRouter();
        const random = generator(21);
        const seen = new Set<number>();
        for (let i = 0; i < 6000; i += 1) {
            const request = generatedRequest(random);
            const label = `seed 21 case ${i}: ${request.method} ${request.url} ${JSON.stringify([...request.headers])}`;
            const copy = request.clone();
            const theirs = await snapshot(await auth.handler(request));
            const own = await snapshot(await ours.handle(copy));
            expect(own, label).toEqual(theirs);
            seen.add(theirs.status);
        }
        // The generator reached every kind of answer the runtime gives.
        for (const status of [200, 201, 302, 400, 401, 403, 404, 415, 418, 500]) {
            expect(seen, `status ${status}`).toContain(status);
        }
    }, 120_000);

    it("uses the same default for the origin check and the limiter in this environment", async () => {
        const context = await libraryAuth(
            { user: [], session: [], account: [], verification: [] },
            {
                advanced: { cookiePrefix: "polaris", useSecureCookies: false }
            }
        ).$context;
        const { defaultSkipOriginCheck } = await import("../../src/core/origin.js");
        expect(defaultSkipOriginCheck()).toBe(context.skipOriginCheck);
        expect(RATE_LIMIT_ON_BY_DEFAULT).toBe(context.rateLimit.enabled);
    });
});

describe("the rate limiter", () => {
    it("refuses the same requests, with the same wait, as the library", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
        const auth = libraryAuth(
            { user: [], session: [], account: [], verification: [], twoFactor: [], deviceCode: [] },
            {
                rateLimit: { enabled: true },
                plugins: [
                    libraryProbe(),
                    twoFactor(),
                    deviceAuthorization({ expiresIn: "120s", interval: "3s" }),
                    magicLink({ sendMagicLink: async () => undefined })
                ]
            }
        );
        const ours = ownRouter(
            createRateLimiter({
                basePath: "/api/auth",
                enabled: true,
                pluginRules: [SECOND_FACTOR_RULE, qrSignInRule(120), EMAILED_LINK_RULE]
            })
        );
        const random = generator(22);
        const addresses = [
            null,
            "203.0.113.7",
            "203.0.113.8",
            "2001:db8:1:2:3:4:5:6",
            "2001:DB8:1:2:ffff::1",
            "::ffff:203.0.113.7",
            "203.0.113.7, 198.51.100.1",
            "garbage",
            "fe80::1%eth0"
        ];
        const paths = [
            "/api/auth/sign-in/email",
            "/api/auth/sign-in/magic-link",
            "/api/auth/magic-link/verify",
            "/api/auth/two-factor/send-otp",
            "/api/auth/two-factor",
            "/api/auth/device",
            "/api/auth/device/",
            "/api/auth/device/code",
            "/api/auth/request-password-reset",
            "/api/auth/change-email",
            "/api/auth/probe/status",
            "/api/auth/unknown",
            "/api/other"
        ];
        let refused = 0;
        for (let i = 0; i < 1200; i += 1) {
            vi.setSystemTime(new Date(Date.now() + random.int(random.chance(0.03) ? 90_000 : 400)));
            const address = random.pick(addresses);
            const headers = new Headers();
            if (address) headers.set("x-forwarded-for", address);
            const url = `${APP}${random.pick(paths)}`;
            const theirs = await auth.handler(new Request(url, { headers }));
            const own = await ours.handle(new Request(url, { headers }));
            const label = `seed 22 case ${i}: ${url} ${address}`;
            expect(own.status === 429, label).toBe(theirs.status === 429);
            if (theirs.status === 429) {
                refused += 1;
                expect(await snapshot(own), label).toEqual(await snapshot(theirs));
            }
        }
        expect(refused).toBeGreaterThan(50);
    }, 120_000);
});

describe("a session read that fails", () => {
    it("answers the store failure the same as the library", async () => {
        let fail = false;
        const rows: Record<string, unknown>[] = [];
        const db = {
            user: [] as Record<string, unknown>[],
            account: [] as Record<string, unknown>[],
            verification: [] as Record<string, unknown>[],
            get session() {
                if (fail) throw new Error("database unavailable");
                return rows;
            },
            set session(value) {
                rows.splice(0, rows.length, ...value);
            }
        };
        const auth = libraryAuth(db as never);
        const signUp = await auth.api.signUpEmail({
            body: {
                email: "fixture.user@example.test",
                password: "Fixture-Password-123",
                name: "Fixture"
            },
            returnHeaders: true
        });
        const cookie = signUp.headers.getSetCookie()[0]!.split(";")[0]!;
        const store: SessionStore<{ token: string; expiresAt: Date }, unknown> = {
            find: async (token) => {
                if (fail) throw new Error("database unavailable");
                const row = rows.find((entry) => entry.token === token);
                return row ? { session: row as never, user: { id: row.userId } } : null;
            },
            renew: async () => null,
            remove: async () => undefined
        };
        const ours = createAuthRouter({
            basePath: "/api/auth",
            skipOriginCheck: false,
            context: async () =>
                createAuthContext({
                    secret: SECRET,
                    baseURL: `${APP}/api/auth`,
                    trustedOrigins: [APP]
                }),
            endpoints: [
                defineEndpoint(
                    "/get-session",
                    { method: "GET", metadata: { noStore: true } },
                    async (ctx) => {
                        const read = await readSessionOrFail({
                            cookieHeader: ctx.headers?.get("cookie") ?? null,
                            secret: SECRET,
                            policy: POLICY,
                            store
                        });
                        for (const line of read.setCookies)
                            ctx.responseHeaders.append("set-cookie", line);
                        return read.status === "none" ? null : { active: true };
                    }
                )
            ]
        });
        const headers = [
            cookie,
            `${cookie}; polaris.session_data=x; polaris.session_data.0=y`,
            "polaris.session_data=x",
            "polaris.session_token=stray.value"
        ];
        for (const value of headers) {
            fail = true;
            const request = () =>
                new Request(`${APP}/api/auth/get-session`, { headers: { cookie: value } });
            const theirs = await snapshot(await auth.handler(request()));
            const own = await snapshot(await ours.handle(request()));
            expect(own, value).toEqual(theirs);
            fail = false;
        }
        expect(
            (
                await snapshot(
                    await auth.handler(
                        new Request(`${APP}/api/auth/get-session`, { headers: { cookie } })
                    )
                )
            ).status
        ).toBe(200);
    });
});

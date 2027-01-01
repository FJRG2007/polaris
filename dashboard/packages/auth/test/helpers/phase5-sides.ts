/**
 * The library and Polaris's own router, each with everything a deployment runs:
 * second factor, passkeys, QR sign-in, emailed links, several accounts and the
 * two app-proved sign-ins, configured as `auth.ts` configures them.
 *
 * A request carrying `SERVER_CALL` is made the way a server action makes one:
 * straight at the endpoint, with no request, which is what the sealed paths ask.
 */

import { betterAuth } from "better-auth";
import { randomUUID } from "node:crypto";
import type { Side } from "./differential.js";
import { passkey } from "@better-auth/passkey";
import type { FakePrisma } from "./fake-prisma.js";
import { APP, SECRET } from "./two-factor-sides.js";
import { AuthError } from "../../src/core/errors.js";
import { setSessionCookie } from "better-auth/cookies";
import { authCookie } from "../../src/core/cookies.js";
import { createAuthStore } from "../../src/core/store.js";
import { sessionCookies } from "../../src/core/session.js";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createAuthRouter } from "../../src/core/router.js";
import { trustedOriginsFor } from "../../src/core/origin.js";
import type { ContextInput } from "../../src/core/endpoint.js";
import { createAuthMiddleware, APIError } from "better-auth/api";
import { deviceAuthorization, twoFactor } from "better-auth/plugins";
import { deviceEndpoints } from "../../src/core/endpoints/device.js";
import { passkeyEndpoints } from "../../src/core/endpoints/passkey.js";
import { twoFactorPlugin } from "../../src/core/endpoints/two-factor/index.js";
import { emailedLinkEndpoints } from "../../src/core/endpoints/emailed-link.js";
import { emailLinkPlugin, MAGIC_LINK_VERIFY_PATH } from "../../src/email-link.js";
import { multiSessionEndpoints } from "../../src/core/endpoints/multi-session.js";
import { sealedSignInEndpoints } from "../../src/core/endpoints/sealed-sign-in.js";
import { opaqueSignInPlugin, OPAQUE_SIGN_IN_PATH } from "../../src/opaque-sign-in.js";
import { deviceAccountsPlugin, MAX_DEVICE_ACCOUNTS } from "../../src/device-accounts.js";
import { ACCOUNT_ENDPOINTS, createAccountContext } from "../../src/core/endpoints/index.js";
import { connectionSignInPlugin, CONNECTION_SIGN_IN_PATH } from "../../src/connection-sign-in.js";

export const SERVER_CALL = "x-fixture-server-call";
export const RP_ID = "polaris.fixture.test";
export const APK_ORIGIN = "android:apk-key-hash:Zml4dHVyZS1jZXJ0aWZpY2F0ZS1kaWdlc3QtMDAwMDA";
export const ORIGINS = [`https://${RP_ID}`, `http://${RP_ID}`, APK_ORIGIN];
export const CLIENT_ID = "polaris-dashboard";

const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const COOKIES = sessionCookies(POLICY);

export interface Mailed {
    to: string;
    text: string;
}

export interface Phase5Side extends Side {
    mail: Mailed[];
}

export interface Phase5Options {
    /** Addresses that asked for sign-in by emailed link. */
    readonly linkAllowed?: (email: string) => boolean;
    /** Stores the side's own hooks cannot reach are passed in. */
    readonly log?: (message: string, ...details: unknown[]) => void;
}

/** The passkey name rule `auth.ts` applies, over the fake tables. */
function nameRefusal(fake: FakePrisma, userId: string, name: unknown): string | null {
    const wanted = typeof name === "string" ? name.trim() : "";
    if (!wanted) return "Name this passkey before adding it.";
    const taken = (fake.tables.passkey ?? []).some(
        (row) =>
            row.userId === userId && String(row.name).toLowerCase() === wanted.toLowerCase()
    );
    return taken ? "One of your passkeys is already called that." : null;
}

const DISABLED = {
    message: "This passkey is turned off. Sign in another way, or turn it back on under Security.",
    code: "PASSKEY_DISABLED"
};

function passkeyOff(fake: FakePrisma, credentialId: string): boolean {
    return (fake.tables.passkey ?? []).some(
        (row) => row.credentialID === credentialId && row.disabledAt
    );
}

function stamp(fake: FakePrisma, credentialId: string): void {
    for (const row of fake.tables.passkey ?? [])
        if (row.credentialID === credentialId) row.lastUsedAt = new Date();
}

function serverCall(request: Request): boolean {
    return request.headers.has(SERVER_CALL);
}

async function parts(request: Request) {
    const headers = new Headers(request.headers);
    headers.delete(SERVER_CALL);
    headers.delete("content-type");
    const url = new URL(request.url);
    const text = request.body ? await request.text() : "";
    return {
        path: url.pathname.slice("/api/auth".length),
        method: request.method,
        headers,
        body: text ? (JSON.parse(text) as unknown) : undefined,
        query: Object.fromEntries(url.searchParams)
    };
}

const DEVICE_PATHS = new Set([
    "/device/code",
    "/device",
    "/device/approve",
    "/device/deny",
    "/device/token"
]);

/** `auth.ts`'s sealing of the device flow and its cookie on the exchange. */
function sealedDeviceFlow() {
    const plugin = deviceAuthorization({
        expiresIn: "120s",
        interval: "3s",
        validateClient: (clientId: string) => clientId === CLIENT_ID
    }) as any;
    return {
        ...plugin,
        hooks: {
            before: [
                {
                    matcher: (context: any) => DEVICE_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async (ctx) => {
                        if (!ctx.request) return;
                        throw new APIError("NOT_FOUND", { message: "Not found" });
                    })
                }
            ],
            after: [
                {
                    matcher: (context: any) => context.path === "/device/token",
                    handler: createAuthMiddleware(async (ctx) => {
                        const issued = ctx.context.newSession;
                        if (issued) await setSessionCookie(ctx, issued);
                    })
                }
            ]
        }
    };
}

const challenged = (path: string, body: unknown) =>
    path === MAGIC_LINK_VERIFY_PATH ||
    path === OPAQUE_SIGN_IN_PATH ||
    (path === CONNECTION_SIGN_IN_PATH &&
        (body as { challenge?: unknown } | undefined)?.challenge === true);

/** The second-factor gate widened to the sign-ins `auth.ts` also challenges. */
function widenedTwoFactor() {
    const plugin = twoFactor({ issuer: "Polaris" }) as any;
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            after: plugin.hooks.after.map((hook: any) =>
                hook.matcher({ path: "/sign-in/email" })
                    ? {
                          ...hook,
                          matcher: (context: any) =>
                              hook.matcher(context) ||
                              challenged(context.path ?? "", context.body)
                      }
                    : hook
            )
        }
    };
}

export function libraryPhase5(fake: FakePrisma, options: Phase5Options = {}): Phase5Side {
    const mail: Mailed[] = [];
    const auth = betterAuth({
        secret: SECRET,
        baseURL: APP,
        database: prismaAdapter(fake.client as never, { provider: "postgresql" }),
        emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 10 },
        session: { expiresIn: POLICY.expiresIn, updateAge: POLICY.updateAge, freshAge: 0 },
        trustedOrigins: [APP],
        plugins: [
            widenedTwoFactor(),
            sealedDeviceFlow(),
            connectionSignInPlugin(),
            opaqueSignInPlugin(),
            passkey({
                rpID: RP_ID,
                rpName: "Polaris",
                origin: ORIGINS,
                registration: {
                    afterVerification: async ({ ctx, user }) => {
                        const refusal = nameRefusal(
                            fake,
                            user.id,
                            (ctx.body as { name?: unknown }).name
                        );
                        if (refusal) throw new APIError("BAD_REQUEST", { message: refusal });
                    }
                },
                authentication: {
                    afterVerification: async ({ clientData }) => {
                        if (passkeyOff(fake, clientData.id))
                            throw new APIError("UNAUTHORIZED", DISABLED);
                        stamp(fake, clientData.id);
                    }
                }
            }),
            emailLinkPlugin({
                allowed: async (email) => options.linkAllowed?.(email) ?? true,
                send: async (message) => {
                    mail.push({ to: message.to, text: message.text });
                    return {};
                }
            }),
            deviceAccountsPlugin()
        ],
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
    const handle = async (request: Request): Promise<Response> => {
        if (!serverCall(request)) return auth.handler(request);
        const call = await parts(request);
        const endpoint = (Object.values(auth.api) as any[]).find((one) => one.path === call.path);
        return endpoint({
            method: call.method,
            headers: call.headers,
            body: call.body,
            query: call.query,
            asResponse: true
        });
    };
    return { fake, sent: [], mail, handle };
}

export function ownPhase5(fake: FakePrisma, options: Phase5Options = {}): Phase5Side {
    const mail: Mailed[] = [];
    const store = createAuthStore(fake.client as never, { expiresIn: POLICY.expiresIn });
    const second = twoFactorPlugin({ issuer: "Polaris" }, (ctx: ContextInput) =>
        challenged(ctx.path, ctx.body)
    );
    const sealed = sealedSignInEndpoints();
    const device = deviceEndpoints({
        expiresInSeconds: 120,
        intervalSeconds: 3,
        clientId: CLIENT_ID
    });
    const passkeys = passkeyEndpoints({
        rpID: RP_ID,
        rpName: "Polaris",
        origins: ORIGINS,
        registrationVerified: ({ userId, name }) => {
            const refusal = nameRefusal(fake, userId, name);
            if (refusal) throw new AuthError("BAD_REQUEST", { message: refusal });
        },
        authenticationVerified: ({ credentialId }) => {
            if (passkeyOff(fake, credentialId)) throw new AuthError("UNAUTHORIZED", DISABLED);
            stamp(fake, credentialId);
        }
    });
    const links = emailedLinkEndpoints({
        allowed: async (email) => options.linkAllowed?.(email) ?? true,
        send: async (message) => {
            mail.push({ to: message.to, text: message.text });
            return {};
        }
    });
    const accounts = multiSessionEndpoints({ maximumSessions: MAX_DEVICE_ACCOUNTS });
    const groups = [sealed, device, passkeys, links, accounts];
    const endpoints = [
        ...ACCOUNT_ENDPOINTS,
        ...second.endpoints,
        ...groups.flatMap((group) => group.endpoints)
    ];
    const log = options.log ?? (() => {});
    const context = async (request: Request) =>
        createAccountContext({
            secret: SECRET,
            baseURL: `${APP}/api/auth`,
            trustedOrigins: await trustedOriginsFor(APP, undefined, request),
            store,
            policy: POLICY,
            authCookies: COOKIES,
            createAuthCookie: authCookie,
            logger: { error: log, warn: log, info: log }
        }) as never;
    const router = createAuthRouter({
        basePath: "/api/auth",
        endpoints,
        hooks: {
            before: groups.flatMap((group) => group.before ?? []),
            after: [second.gate, ...groups.flatMap((group) => group.after ?? [])]
        },
        skipOriginCheck: false,
        context
    });
    const handle = async (request: Request): Promise<Response> => {
        if (!serverCall(request)) return router.handle(request);
        const call = await parts(request);
        const endpoint = endpoints.find((one) => one.path === call.path)!;
        return router.dispatch(endpoint, {
            path: call.path,
            method: call.method,
            params: {},
            body: call.body,
            query: call.query,
            headers: call.headers,
            request: undefined,
            context: await context(request)
        });
    };
    return { fake, sent: [], mail, handle };
}

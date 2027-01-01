/**
 * What better-auth 1.7.30 leaves open around its second-step and passkey routes,
 * closed in front of it (VULN-0069 to VULN-0073). A plugin of its own, so the
 * hooks run for the browser's requests and for Polaris's own `auth.api` calls
 * alike, and the library's plugins stay as they are.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { spendTotpStep } from "./totp.js";
import type { AuthContext, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { revokeTrustedDevices, SECOND_FACTOR_LIMITED, TOTP_CODE_USED } from "./two-factor.js";

export { SECOND_FACTOR_LIMITED, TOTP_CODE_USED };

/** Wrong codes one session, and one account across its sessions, may enter per
 *  window. The session's is the smaller, so one stolen session runs out long
 *  before it can use up what the owner's own sessions have. */
export const SESSION_CODE_LIMIT = 10;
export const ACCOUNT_CODE_LIMIT = 30;
export const CODE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

const VERIFY_TOTP = "/two-factor/verify-totp";
const VERIFY_PATHS: ReadonlySet<string> = new Set([
    VERIFY_TOTP,
    "/two-factor/verify-otp",
    "/two-factor/verify-backup-code"
]);
const ENABLE = "/two-factor/enable";
const DISABLE = "/two-factor/disable";
const PASSKEY_VERIFY = "/passkey/verify-authentication";

/** A credential id is at most 1023 bytes, which is 1364 characters encoded. */
const passkeyAnswer = z.object({ response: z.object({ id: z.string().min(1).max(1500) }) });

interface Asker {
    userId: string;
    /** Null while the sign-in is still waiting for its second step. */
    sessionId: string | null;
    twoFactorEnabled: boolean;
}

/** What of a hook's context names the caller. */
interface HookContext {
    getSignedCookie(name: string, secret: string): Promise<unknown>;
    context: AuthContext;
}

/** Who better-auth will treat this request as: its session, or else the account
 *  its pending second-step cookie names. */
async function asker(ctx: HookContext): Promise<Asker | null> {
    const token = await ctx.getSignedCookie(
        ctx.context.authCookies.sessionToken.name,
        ctx.context.secret
    );
    if (typeof token === "string" && token) {
        const found = await ctx.context.internalAdapter.findSession(token);
        if (found && new Date(found.session.expiresAt).getTime() > Date.now()) {
            const user = found.user as { id: string; twoFactorEnabled?: unknown };
            return {
                userId: user.id,
                sessionId: found.session.id,
                twoFactorEnabled: user.twoFactorEnabled === true
            };
        }
    }
    const cookie = ctx.context.createAuthCookie("two_factor");
    const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    if (typeof challenge !== "string" || !challenge) return null;
    const pending = await ctx.context.internalAdapter.findVerificationValue(challenge);
    return pending ? { userId: pending.value, sessionId: null, twoFactorEnabled: true } : null;
}

const sessionKey = (sessionId: string) => `second-factor-session:${sessionId}`;
const accountKey = (userId: string) => `second-factor-account:${userId}`;

/** Count one attempt, atomically, before it is checked - so a burst of parallel
 *  guesses is counted guess by guess. False once the window is spent. */
async function take(key: string, limit: number): Promise<boolean> {
    const now = new Date();
    await prisma.rateLimitCounter.deleteMany({ where: { key, expiresAt: { lte: now } } });
    const count = () =>
        prisma.rateLimitCounter.upsert({
            where: { key },
            create: {
                key,
                count: 1,
                windowStart: now,
                expiresAt: new Date(now.getTime() + CODE_LIMIT_WINDOW_MS)
            },
            update: { count: { increment: 1 } },
            select: { count: true }
        });
    // Two first attempts can both try to create the row; the loser counts again.
    const row = await count().catch(count);
    return row.count <= limit;
}

/** A right answer is not a guess: the session starts clean, and the account
 *  gets this one attempt back. */
async function settle(held: { userId: string; sessionId: string }): Promise<void> {
    await prisma.rateLimitCounter.deleteMany({ where: { key: sessionKey(held.sessionId) } });
    await prisma.rateLimitCounter.updateMany({
        where: { key: accountKey(held.userId), count: { gt: 0 } },
        data: { count: { decrement: 1 } }
    });
}

export function codeGuardsPlugin(): BetterAuthPlugin {
    /** Keyed on the request's headers, which the before and after hooks of one
     *  call share. */
    const attempts = new WeakMap<Headers, { userId: string; sessionId: string }>();
    const switching = new WeakMap<Headers, string>();

    return {
        id: "polaris-code-guards",
        hooks: {
            before: [
                {
                    matcher: (context) => context.path === PASSKEY_VERIFY,
                    handler: createAuthMiddleware(async (ctx) => {
                        // The library matches this id in a database filter, and
                        // takes any shape for it.
                        if (!passkeyAnswer.safeParse(ctx.body).success) {
                            throw new APIError("BAD_REQUEST", { message: "Invalid body." });
                        }
                    })
                },
                {
                    matcher: (context) => VERIFY_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async (ctx) => {
                        const who = await asker(ctx);
                        if (!who) return;
                        const { userId, sessionId } = who;
                        // Only a signed-in caller is counted here. A sign-in has
                        // the library's own lockout, which this never touches.
                        if (sessionId) {
                            if (
                                !(await take(sessionKey(sessionId), SESSION_CODE_LIMIT)) ||
                                !(await take(accountKey(userId), ACCOUNT_CODE_LIMIT))
                            ) {
                                throw new APIError("TOO_MANY_REQUESTS", {
                                    code: SECOND_FACTOR_LIMITED,
                                    message: "Too many wrong codes. Try again in 15 minutes."
                                });
                            }
                            if (ctx.headers) attempts.set(ctx.headers, { userId, sessionId });
                        }
                        if (ctx.path !== VERIFY_TOTP) return;
                        const code = (ctx.body as { code?: unknown } | undefined)?.code;
                        if (typeof code !== "string") return;
                        if ((await spendTotpStep(userId, code)) === "used") {
                            if (sessionId) await settle({ userId, sessionId });
                            throw new APIError("UNAUTHORIZED", {
                                code: TOTP_CODE_USED,
                                message: "That code was already used. Wait for the next one."
                            });
                        }
                    })
                },
                {
                    matcher: (context) => context.path === ENABLE || context.path === DISABLE,
                    handler: createAuthMiddleware(async (ctx) => {
                        // A sent code is only switched on by Polaris once one has
                        // arrived (armFactorByEmail). The library's own "otp"
                        // method would switch it on unproven.
                        if (
                            ctx.path === ENABLE &&
                            (ctx.body as { method?: unknown } | undefined)?.method === "otp"
                        ) {
                            throw new APIError("BAD_REQUEST", {
                                message: "Set up a second step under Security."
                            });
                        }
                        const who = await asker(ctx);
                        if (!who?.sessionId || !ctx.headers) return;
                        // Passes left from before the second step was off must not
                        // come back with it.
                        if (ctx.path === DISABLE || !who.twoFactorEnabled) {
                            switching.set(ctx.headers, who.userId);
                        }
                    })
                }
            ],
            after: [
                {
                    matcher: (context) => VERIFY_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async (ctx) => {
                        const held = ctx.headers && attempts.get(ctx.headers);
                        if (held && !isAPIError(ctx.context.returned)) await settle(held);
                    })
                },
                {
                    matcher: (context) => context.path === ENABLE || context.path === DISABLE,
                    handler: createAuthMiddleware(async (ctx) => {
                        const userId = ctx.headers && switching.get(ctx.headers);
                        if (!userId || isAPIError(ctx.context.returned)) return;
                        await revokeTrustedDevices(userId);
                    })
                }
            ]
        }
    };
}

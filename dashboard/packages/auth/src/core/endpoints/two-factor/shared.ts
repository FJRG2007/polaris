/**
 * What every second-factor endpoint shares: who is answering (a signed-in
 * caller, or somebody holding the challenge a first factor left), how many
 * guesses a challenge and an account have left, and the session a success
 * gives.
 *
 * - A challenge is a signed cookie naming two rows: whose it is, and how many
 *   codes it has refused. The counter is spent and written again, so
 *   concurrent requests cannot share an attempt.
 * - An account takes `MAX_FAILED_VERIFICATIONS` refusals in a row, across
 *   challenges and factors, then is locked for `LOCKOUT_SECONDS`.
 * - Arming or removing a factor replaces the caller's session with a new one
 *   that continues it: same address, agent and creation time.
 */

import { ordered } from "../../store.js";
import { AuthError, type ErrorCode } from "../../errors.js";
import type { AuthStore, StoredSessionRow, StoredUser } from "../../store.js";
import {
    newTrustDeviceId,
    TRUST_DEVICE_COOKIE,
    TRUST_DEVICE_MAX_AGE,
    TWO_FACTOR_COOKIE,
    trustDeviceValue
} from "../../tokens.js";
import {
    ACCOUNT_ERRORS,
    expireCookie,
    sessionOf,
    setSessionCookie,
    userOutput,
    type AccountEndpointContext,
    type SessionPair
} from "../kit.js";

export const MAX_CHALLENGE_ATTEMPTS = 5;
export const MAX_FAILED_VERIFICATIONS = 10;
export const LOCKOUT_SECONDS = 900;

export interface SentCodeOptions {
    /** Minutes a sent code is good for. */
    readonly periodMinutes: number;
    readonly allowedAttempts: number;
    readonly send: (
        input: { user: StoredUser; otp: string },
        ctx: AccountEndpointContext
    ) => Promise<void> | void;
}

export interface TwoFactorOptions {
    readonly issuer: string;
    /** Left out when the deployment cannot send: the sent-code paths refuse. */
    readonly sentCode?: SentCodeOptions;
}

function code(value: string, message: string): ErrorCode {
    return { code: value, message };
}

export const TWO_FACTOR_ERRORS = {
    OTP_NOT_CONFIGURED: code("OTP_NOT_CONFIGURED", "OTP is not available"),
    OTP_HAS_EXPIRED: code("OTP_HAS_EXPIRED", "OTP has expired"),
    TOTP_NOT_ENABLED: code("TOTP_NOT_ENABLED", "TOTP not enabled"),
    TOTP_ALREADY_ENABLED: code("TOTP_ALREADY_ENABLED", "TOTP is already enabled"),
    TWO_FACTOR_NOT_ENABLED: code("TWO_FACTOR_NOT_ENABLED", "Two factor isn't enabled"),
    BACKUP_CODES_NOT_ENABLED: code("BACKUP_CODES_NOT_ENABLED", "Backup codes aren't enabled"),
    INVALID_BACKUP_CODE: code("INVALID_BACKUP_CODE", "Invalid backup code"),
    INVALID_CODE: code("INVALID_CODE", "Invalid code"),
    TOO_MANY_ATTEMPTS: code(
        "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE",
        "Too many attempts. Please request a new code."
    ),
    ACCOUNT_TEMPORARILY_LOCKED: code(
        "ACCOUNT_TEMPORARILY_LOCKED",
        "Too many failed verification attempts. Your account is temporarily locked. Please try again later."
    ),
    INVALID_TWO_FACTOR_COOKIE: code("INVALID_TWO_FACTOR_COOKIE", "Invalid two factor cookie")
} as const;

export type TwoFactorRow = {
    id: string;
    userId: string;
    secret: string;
    backupCodes: string;
    verified: boolean | null;
    failedVerificationCount: number | null;
    lockedUntil: Date | null;
};

export async function findTwoFactor(
    store: AuthStore,
    userId: string
): Promise<TwoFactorRow | null> {
    return (await store.findTwoFactor(userId)) as TwoFactorRow | null;
}

const badCookie = () =>
    AuthError.of("UNAUTHORIZED", TWO_FACTOR_ERRORS.INVALID_TWO_FACTOR_COOKIE);

export interface ChallengeAttempt {
    recordFailure(): Promise<void>;
    /** Give the attempt back when the check itself could not be made. */
    restore(): Promise<void>;
}

export interface Verifier {
    readonly user: StoredUser;
    /** The caller's session; null while this is a sign-in being challenged. */
    readonly current: SessionPair | null;
    /** What a sent code is stored under. */
    readonly key: string;
    /** Finish: issue the session the challenge was holding back. */
    valid(): Promise<Record<string, unknown>>;
    beginAttempt(): Promise<ChallengeAttempt | null>;
}

interface VerifyBody {
    trustDevice?: boolean;
}

export async function verifier(ctx: AccountEndpointContext<any>): Promise<Verifier> {
    const current = await sessionOf(ctx, { fresh: true });
    const { store, secret, authCookies } = ctx.context;
    if (current) {
        return {
            user: current.user,
            current,
            key: `${current.user.id}!${current.session.id}`,
            valid: async () => ({
                token: current.session.token,
                user: userOutput(current.user)
            }),
            beginAttempt: async () => null
        };
    }
    const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
    const challenge = await ctx.getSignedCookie(cookie.name, secret);
    if (!challenge) throw badCookie();
    const held = await store.findVerificationValue(challenge);
    if (!held || !(new Date(held.expiresAt as Date).getTime() > Date.now())) throw badCookie();
    const found = await store.findUserById(String(held.value));
    if (!found) throw badCookie();
    const user = ordered("user", found) as StoredUser;
    const dontRemember = await ctx.getSignedCookie(authCookies.dontRemember.name, secret);
    const body = (ctx.body ?? {}) as VerifyBody;

    return {
        user,
        current: null,
        key: challenge,
        valid: async () => {
            const spent = await store.consumeVerificationValue(challenge);
            if (!spent || spent.value !== user.id) {
                expireCookie(ctx, cookie);
                throw badCookie();
            }
            const session = await store.createSession(user.id, {
                dontRemember: !!dontRemember,
                headers: ctx.headers ?? ctx.request?.headers,
                context: ctx
            });
            if (!session) {
                throw new AuthError("INTERNAL_SERVER_ERROR", {
                    message: "failed to create session",
                    code: "FAILED_TO_CREATE_SESSION"
                });
            }
            await setSessionCookie(ctx, { session, user });
            expireCookie(ctx, cookie);
            if (body.trustDevice && (await issueTrustedDevice(ctx, user.id))) {
                // A remembered browser is remembered: the one-day choice ends with it.
                expireCookie(ctx, authCookies.dontRemember);
            }
            return { token: session.token, user: userOutput(user) };
        },
        beginAttempt: async () => {
            const identifier = `2fa-attempts-${challenge}`;
            const counter = await store.consumeVerificationValue(identifier).catch(() => null);
            if (!counter) throw badCookie();
            const parsed = Number(counter.value);
            const attempts =
                Number.isInteger(parsed) && parsed >= 0 ? parsed : MAX_CHALLENGE_ATTEMPTS;
            if (attempts >= MAX_CHALLENGE_ATTEMPTS) {
                try {
                    await store.consumeVerificationValue(challenge);
                } catch {
                    expireCookie(ctx, cookie);
                    throw new AuthError("INTERNAL_SERVER_ERROR", {
                        message: "Failed to invalidate two-factor challenge",
                        code: "FAILED_TO_INVALIDATE_TWO_FACTOR_CHALLENGE"
                    });
                }
                expireCookie(ctx, cookie);
                throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.TOO_MANY_ATTEMPTS);
            }
            const rearm = async (count: number) => {
                await store
                    .createVerificationValue({
                        identifier,
                        value: `${count}`,
                        expiresAt: held.expiresAt as Date
                    })
                    .catch(() => null);
            };
            return {
                recordFailure: () => rearm(attempts + 1),
                restore: () => rearm(attempts)
            };
        }
    };
}

/** A new pass for this browser: its row, and the signed cookie naming it. */
export async function issueTrustedDevice(
    ctx: AccountEndpointContext<any>,
    userId: string
): Promise<boolean> {
    const { store, secret } = ctx.context;
    const cookie = ctx.context.createAuthCookie(TRUST_DEVICE_COOKIE, {
        maxAge: TRUST_DEVICE_MAX_AGE
    });
    const trustId = newTrustDeviceId();
    const value = trustDeviceValue(secret, userId, trustId);
    const stored = await store.createVerificationValue({
        identifier: trustId,
        value: userId,
        expiresAt: new Date(Date.now() + TRUST_DEVICE_MAX_AGE * 1000)
    });
    if (!stored) return false;
    await ctx.setSignedCookie(cookie.name, value, secret, cookie.attributes);
    return true;
}

/** Refuse a locked account; clear a lock that has run out. */
export async function assertNotLockedOut(store: AuthStore, row: TwoFactorRow): Promise<void> {
    if (!row.lockedUntil) return;
    if (new Date(row.lockedUntil).getTime() > Date.now())
        throw AuthError.of("TOO_MANY_REQUESTS", TWO_FACTOR_ERRORS.ACCOUNT_TEMPORARILY_LOCKED);
    await store.updateTwoFactor(
        { id: row.id, lockedUntil: { lte: new Date() } },
        { failedVerificationCount: 0, lockedUntil: null }
    );
}

/** Count one refusal against the account, and lock it when the budget is spent. */
export async function recordFailure(store: AuthStore, row: TwoFactorRow): Promise<void> {
    const counted = await store.updateTwoFactor(
        { id: row.id },
        { failedVerificationCount: { increment: 1 } }
    );
    if (Number(counted?.failedVerificationCount ?? 0) < MAX_FAILED_VERIFICATIONS) return;
    await store.updateTwoFactor(
        { id: row.id, failedVerificationCount: { gte: MAX_FAILED_VERIFICATIONS } },
        { lockedUntil: new Date(Date.now() + LOCKOUT_SECONDS * 1000) }
    );
}

export async function resetFailures(store: AuthStore, row: TwoFactorRow): Promise<void> {
    await store.updateTwoFactor({ id: row.id }, { failedVerificationCount: 0, lockedUntil: null });
}

/** The caller's session replaced by one that continues it. */
export async function replaceSession(
    ctx: AccountEndpointContext<any>,
    session: StoredSessionRow,
    user: StoredUser
): Promise<StoredSessionRow> {
    const { store } = ctx.context;
    const next = await store.createSession(user.id, {
        override: session,
        headers: ctx.headers ?? ctx.request?.headers,
        context: ctx
    });
    if (!next) {
        throw AuthError.of("INTERNAL_SERVER_ERROR", ACCOUNT_ERRORS.FAILED_TO_CREATE_SESSION);
    }
    await setSessionCookie(ctx, { session: next, user });
    await store.deleteSession(session.token);
    return next;
}

/** The sensitive endpoints' session: read from the store, never a remembered one. */
export async function storedSession(ctx: AccountEndpointContext<any>): Promise<SessionPair> {
    const pair = await sessionOf(ctx, { fresh: true });
    if (!pair) throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.UNAUTHORIZED);
    return pair;
}

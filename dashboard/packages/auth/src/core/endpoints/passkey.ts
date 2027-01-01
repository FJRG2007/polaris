/**
 * The seven `/passkey/*` endpoints, over `@simplewebauthn/server`.
 *
 * - The relying party and the origins a ceremony may report are the
 *   deployment's, never the request's.
 * - A challenge lives in a single-use row named by a signed cookie, and is
 *   spent by the first verification that presents it, right or wrong.
 * - A passkey row is only ever changed by its owner.
 */

import type { EndpointPlugin } from "./plugin.js";
import { AuthError, type ErrorCode } from "../errors.js";
import { defineEndpoint, type Endpoint } from "../endpoint.js";
import { object, optional, rules, type Rule } from "../schema.js";
import { URL_SAFE, LOWER, DIGITS, randomString } from "../random.js";
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse
} from "@simplewebauthn/server";
import {
    ACCOUNT_ERRORS,
    requireSession,
    requireStoredSession,
    sessionOf,
    setSessionCookie,
    userOutput,
    type AccountEndpointContext
} from "./kit.js";

/** The challenge cookie's stem: a name installed browsers hold mid-ceremony. */
export const CHALLENGE_COOKIE = "better-auth-passkey";

const CHALLENGE_SECONDS = 300;

const code = (value: string, message: string): ErrorCode => ({ code: value, message });

const ERRORS = {
    CHALLENGE_NOT_FOUND: code("CHALLENGE_NOT_FOUND", "Challenge not found"),
    NOT_ALLOWED: code(
        "YOU_ARE_NOT_ALLOWED_TO_REGISTER_THIS_PASSKEY",
        "You are not allowed to register this passkey"
    ),
    FAILED_TO_VERIFY_REGISTRATION: code(
        "FAILED_TO_VERIFY_REGISTRATION",
        "Failed to verify registration"
    ),
    PASSKEY_NOT_FOUND: code("PASSKEY_NOT_FOUND", "Passkey not found"),
    AUTHENTICATION_FAILED: code("AUTHENTICATION_FAILED", "Authentication failed"),
    UNABLE_TO_CREATE_SESSION: code("UNABLE_TO_CREATE_SESSION", "Unable to create session"),
    USER_NOT_FOUND: code("USER_NOT_FOUND", "User not found"),
    FAILED_TO_UPDATE_PASSKEY: code("FAILED_TO_UPDATE_PASSKEY", "Failed to update passkey")
} as const;

export interface PasskeyOptions {
    readonly rpID: string;
    readonly rpName: string;
    /** Every origin a ceremony may report, the phone app's among them. */
    readonly origins: readonly string[];
    /** Runs after a new credential verified and before its row is written. */
    readonly registrationVerified?: (input: {
        ctx: AccountEndpointContext;
        userId: string;
        name: unknown;
    }) => Promise<void> | void;
    /** Runs after an assertion verified and before its session is made. */
    readonly authenticationVerified?: (input: {
        ctx: AccountEndpointContext;
        credentialId: string;
    }) => Promise<void> | void;
}

async function issueChallenge(ctx: AccountEndpointContext, data: object): Promise<void> {
    const { store, secret, createAuthCookie } = ctx.context;
    const identifier = randomString(32, URL_SAFE);
    const cookie = createAuthCookie(CHALLENGE_COOKIE);
    const stored = await store.createVerificationValue(
        {
            identifier,
            value: JSON.stringify(data),
            expiresAt: new Date(Date.now() + CHALLENGE_SECONDS * 1000)
        },
        ctx
    );
    if (!stored)
        throw AuthError.of(
            "INTERNAL_SERVER_ERROR",
            ACCOUNT_ERRORS.FAILED_TO_CREATE_VERIFICATION
        );
    await ctx.setSignedCookie(cookie.name, identifier, secret, {
        ...cookie.attributes,
        maxAge: CHALLENGE_SECONDS
    });
}

interface Challenge {
    type: string;
    expectedChallenge: string;
    userData: { id: string; name?: string; displayName?: string };
}

/** Spend the challenge this browser holds, for one kind of ceremony. */
async function takeChallenge(
    ctx: AccountEndpointContext,
    ceremony: "registration" | "authentication"
): Promise<Challenge> {
    const missing = () => AuthError.of("BAD_REQUEST", ERRORS.CHALLENGE_NOT_FOUND);
    const cookie = ctx.context.createAuthCookie(CHALLENGE_COOKIE);
    const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    if (!identifier) throw missing();
    const row = await ctx.context.store.consumeVerificationValue(identifier);
    if (!row) throw missing();
    const data = JSON.parse(String(row.value)) as Challenge;
    if (data.type !== ceremony) throw missing();
    return data;
}

const descriptor = (row: Record<string, unknown>) => ({
    id: row.credentialID as string,
    transports: (row.transports as string | null | undefined)?.split(",") as never
});

const registerQuery = object(
    {
        authenticatorAttachment: optional(rules.oneOf(["platform", "cross-platform"])),
        name: optional(rules.string()),
        context: optional(rules.string())
    },
    { optional: true }
);

function registerOptions(options: PasskeyOptions): Endpoint {
    return defineEndpoint(
        "/passkey/generate-register-options",
        { method: "GET", query: registerQuery, use: [requireStoredSession, requireSession] },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<
                unknown,
                {
                    authenticatorAttachment?: "platform" | "cross-platform";
                    name?: string;
                    context?: string;
                }
            >;
            const user = ctx.context.session!.user;
            const label = (user.email || user.id) as string;
            const held = await ctx.context.store.findPasskeys(user.id);
            const generated = await generateRegistrationOptions({
                rpName: options.rpName,
                rpID: options.rpID,
                userID: new TextEncoder().encode(randomString(32, `${LOWER}${DIGITS}`)),
                userName: ctx.query?.name || label,
                userDisplayName: label,
                attestationType: "none",
                excludeCredentials: held.map(descriptor),
                authenticatorSelection: {
                    residentKey: "preferred",
                    userVerification: "preferred",
                    ...(ctx.query?.authenticatorAttachment
                        ? { authenticatorAttachment: ctx.query.authenticatorAttachment }
                        : {})
                }
            });
            await issueChallenge(ctx, {
                type: "registration",
                expectedChallenge: generated.challenge,
                userData: { id: user.id, name: label, displayName: label },
                context: ctx.query?.context ?? null
            });
            return generated;
        }
    );
}

function authenticateOptions(options: PasskeyOptions): Endpoint {
    return defineEndpoint(
        "/passkey/generate-authenticate-options",
        { method: "GET" },
        async (raw) => {
            const ctx = raw as AccountEndpointContext;
            const session = await sessionOf(ctx);
            const held = session
                ? await ctx.context.store.findPasskeys(session.user.id)
                : [];
            const generated = await generateAuthenticationOptions({
                rpID: options.rpID,
                userVerification: "preferred",
                ...(held.length ? { allowCredentials: held.map(descriptor) } : {})
            });
            await issueChallenge(ctx, {
                type: "authentication",
                expectedChallenge: generated.challenge,
                userData: { id: session?.user.id || "" }
            });
            return generated;
        }
    );
}

const trimmed = (rule: Rule<string>): Rule<string> => ({
    check: (value) => rule.check(typeof value === "string" ? value.trim() : value)
});

/** Any object, kept whole. */
const dictionary: Rule<Record<string, unknown>> = {
    check: (value) =>
        typeof value === "object" && value !== null && !Array.isArray(value)
            ? { value: value as Record<string, unknown> }
            : {
                  issues: [
                      {
                          message: `Invalid input: expected record, received ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`
                      }
                  ]
              }
};

interface RegistrationBody {
    response: any;
    name?: string;
    createSession?: boolean;
}

function verifyRegistration(options: PasskeyOptions): Endpoint {
    return defineEndpoint(
        "/passkey/verify-registration",
        {
            method: "POST",
            body: object({
                response: rules.any(),
                name: optional(trimmed(rules.string())),
                createSession: optional(rules.boolean())
            }),
            use: [requireStoredSession, requireSession]
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<RegistrationBody>;
            const { store, logger } = ctx.context;
            const response = ctx.body.response;
            const { expectedChallenge, userData } = await takeChallenge(ctx, "registration");
            const session = ctx.context.session;
            if (session?.user.id && userData.id !== session.user.id)
                throw AuthError.of("UNAUTHORIZED", ERRORS.NOT_ALLOWED);
            const failed = (status: "BAD_REQUEST" | "INTERNAL_SERVER_ERROR") =>
                AuthError.of(status, ERRORS.FAILED_TO_VERIFY_REGISTRATION);
            try {
                const verification = await verifyRegistrationResponse({
                    response,
                    expectedChallenge,
                    expectedOrigin: [...options.origins],
                    expectedRPID: options.rpID,
                    requireUserVerification: false
                }).catch((error: unknown) => {
                    logger.error("Failed to verify registration", error);
                    return null;
                });
                const info = verification?.registrationInfo;
                if (!verification?.verified || !info) throw failed("BAD_REQUEST");
                await options.registrationVerified?.({
                    ctx,
                    userId: userData.id,
                    name: ctx.body.name
                });
                const data = {
                    name: ctx.body.name || undefined,
                    userId: userData.id,
                    credentialID: info.credential.id,
                    publicKey: Buffer.from(info.credential.publicKey).toString("base64"),
                    counter: info.credential.counter,
                    deviceType: info.credentialDeviceType,
                    transports: response.response.transports?.join(",") ?? "",
                    backedUp: info.credentialBackedUp,
                    createdAt: new Date(),
                    aaguid: info.aaguid
                };
                if (!ctx.body.createSession) return await store.createPasskey(data);
                const user = await store.findUserById(userData.id);
                if (!user)
                    throw AuthError.of("INTERNAL_SERVER_ERROR", ERRORS.USER_NOT_FOUND);
                const made = await store.transaction(async (tx) => {
                    const passkey = await tx.createPasskey(data);
                    const created = await tx.createSession(user.id, {
                        headers: ctx.headers,
                        context: ctx
                    });
                    if (!created)
                        throw AuthError.of(
                            "INTERNAL_SERVER_ERROR",
                            ERRORS.UNABLE_TO_CREATE_SESSION
                        );
                    return { passkey, session: created };
                });
                await setSessionCookie(ctx, { session: made.session, user });
                return { ...made.passkey, session: made.session, user: userOutput(user) };
            } catch (error) {
                if (error instanceof AuthError) throw error;
                logger.error("Failed to verify registration", error);
                throw failed("INTERNAL_SERVER_ERROR");
            }
        }
    );
}

function verifyAuthentication(options: PasskeyOptions): Endpoint {
    return defineEndpoint(
        "/passkey/verify-authentication",
        { method: "POST", body: object({ response: dictionary }) },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<{ response: any }>;
            const { store, logger } = ctx.context;
            const response = ctx.body.response;
            const { expectedChallenge } = await takeChallenge(ctx, "authentication");
            const passkey = await store.findPasskeyByCredentialId(response.id);
            if (!passkey) throw AuthError.of("UNAUTHORIZED", ERRORS.PASSKEY_NOT_FOUND);
            try {
                const verification = await verifyAuthenticationResponse({
                    response,
                    expectedChallenge,
                    expectedOrigin: [...options.origins],
                    expectedRPID: options.rpID,
                    credential: {
                        ...descriptor(passkey),
                        publicKey: new Uint8Array(
                            Buffer.from(String(passkey.publicKey), "base64")
                        ),
                        counter: passkey.counter as number
                    },
                    requireUserVerification: false
                });
                if (!verification.verified)
                    throw AuthError.of("UNAUTHORIZED", ERRORS.AUTHENTICATION_FAILED);
                await options.authenticationVerified?.({ ctx, credentialId: response.id });
                await store.updatePasskey(passkey.id as string, {
                    counter: verification.authenticationInfo.newCounter
                });
                const session = await store.createSession(passkey.userId as string, {
                    headers: ctx.headers,
                    context: ctx
                });
                if (!session)
                    throw AuthError.of(
                        "INTERNAL_SERVER_ERROR",
                        ERRORS.UNABLE_TO_CREATE_SESSION
                    );
                const user = await store.findUserById(passkey.userId as string);
                if (!user)
                    throw new AuthError("INTERNAL_SERVER_ERROR", { message: "User not found" });
                await setSessionCookie(ctx, { session, user });
                return { session, user: userOutput(user) };
            } catch (error) {
                if (error instanceof AuthError) throw error;
                logger.error("Failed to verify authentication", error);
                throw AuthError.of("BAD_REQUEST", ERRORS.AUTHENTICATION_FAILED);
            }
        }
    );
}

const listPasskeys: Endpoint = defineEndpoint(
    "/passkey/list-user-passkeys",
    { method: "GET", use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        return ctx.context.store.findPasskeys(ctx.context.session!.user.id);
    }
);

/** The caller's own passkey by id, or the refusal `notTheirs` makes. */
async function ownPasskey(
    ctx: AccountEndpointContext,
    id: string,
    notTheirs: () => AuthError
): Promise<void> {
    if (!id)
        throw new AuthError("BAD_REQUEST", { message: "Missing required parameter: id" });
    const row = await ctx.context.store.findPasskey(id);
    if (!row) throw AuthError.of("NOT_FOUND", ERRORS.PASSKEY_NOT_FOUND);
    if (row.userId !== ctx.context.session!.user.id) throw notTheirs();
}

const deletePasskey: Endpoint = defineEndpoint(
    "/passkey/delete-passkey",
    { method: "POST", body: object({ id: rules.string() }), use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ id: string }>;
        await ownPasskey(ctx, ctx.body.id, () => new AuthError("UNAUTHORIZED"));
        await ctx.context.store.deletePasskey(ctx.body.id);
        return { status: true };
    }
);

const updatePasskey: Endpoint = defineEndpoint(
    "/passkey/update-passkey",
    {
        method: "POST",
        body: object({ id: rules.string(), name: trimmed(rules.string({ nonEmpty: true })) }),
        use: [requireSession]
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ id: string; name: string }>;
        await ownPasskey(ctx, ctx.body.id, () =>
            AuthError.of("UNAUTHORIZED", ERRORS.NOT_ALLOWED)
        );
        const passkey = await ctx.context.store.updatePasskey(ctx.body.id, {
            name: ctx.body.name
        });
        if (!passkey)
            throw AuthError.of("INTERNAL_SERVER_ERROR", ERRORS.FAILED_TO_UPDATE_PASSKEY);
        return { passkey };
    }
);

export function passkeyEndpoints(options: PasskeyOptions): EndpointPlugin {
    return {
        endpoints: [
            registerOptions(options),
            authenticateOptions(options),
            verifyRegistration(options),
            verifyAuthentication(options),
            listPasskeys,
            deletePasskey,
            updatePasskey
        ]
    };
}

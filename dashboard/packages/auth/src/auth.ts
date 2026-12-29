/**
 * better-auth configuration for Polaris. Exposed as a factory rather than a
 * module-level singleton so importing this package never reads the environment
 * or constructs a client at load time - the app calls createAuth() once, where
 * POLARIS_* env is guaranteed present.
 *
 * Email/password is the only enabled method for now. The custom isAdmin field is
 * mirrored onto the session user for the admin double-gate, but is input:false so
 * it can never be set through the public sign-up payload - only server code
 * flips it. trustedOrigins stays an allowlist - the app URL, the local names, and
 * the domains this deployment is configured to answer on - to blunt the
 * open-redirect and origin-check classes of issue this library has historically
 * had. A request's own Host header decides only which of those already-trusted
 * names a passkey is bound to; on its own it is the attacker's to set.
 */

import { prisma } from "@polaris/db";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { loadEnv } from "@polaris/config";
import * as hostCookies from "@polaris/core/host-cookies";
import { serveOnTheWire } from "./wire.js";
import type { PasskeyCeremony } from "./passkey-step-up.js";
import { passkey } from "@better-auth/passkey";
import { setSessionCookie } from "better-auth/cookies";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { deviceAccountsPlugin } from "./device-accounts.js";
import { spendProvenPassword } from "./proven-password.js";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import {
    advancedProtectionEnrolled,
    advancedProtectionOwesKey,
    securityProfileOwesKey,
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    emailLinkSignInAllowed,
    keyRecoveryOpen,
    passwordConfirmed,
    removePasskeyAboveFloor,
    sessionMeetsKeyRequirement
} from "./security.js";
import { newDeviceWaitMessage, sessionDeviceStanding } from "./devices.js";
import { deviceAuthorization, twoFactor } from "better-auth/plugins";
import { emailLinkPlugin, MAGIC_LINK_VERIFY_PATH } from "./email-link.js";
import { noteSecondFactor, noteSentCodeAnswered, noteSignIn } from "./sign-in-record.js";
import { connectionSignInPlugin, CONNECTION_SIGN_IN_PATH } from "./connection-sign-in.js";
import { opaqueSignInPlugin, OPAQUE_SIGN_IN_PATH } from "./opaque-sign-in.js";
import {
    ASSERTION_PATHS,
    refuseSessionForEnforcedDomain,
    samlSignUpAllowed,
    samlSsoPlugin
} from "./saml-sso.js";
import { followTrustedDevice, recordTrustedDevice, type DeviceOrigin } from "./two-factor.js";
import { refusesRememberedDevice, spendOutlivedTrustedPass } from "./security-profile.js";
import {
    originHost,
    originIp,
    originUserAgent,
    originUserAgentBrands,
    originUserAgentPlatform,
    numberedPasskeyName,
    passkeyNameKey,
    passkeyRelatedOrigins,
    passkeyRelyingPartyId,
    PASSKEY_NAME_MAX,
    PASSKEY_RP_COOKIE,
    PASSKEY_RP_HEADER,
    QR_SIGN_IN_CLIENT_ID,
    QR_SIGN_IN_POLL_SECONDS,
    QR_SIGN_IN_TTL_SECONDS,
    TWO_FACTOR_CODE_ATTEMPTS,
    TWO_FACTOR_CODE_TTL_MINUTES,
    TWO_FACTOR_METHOD_HEADER,
    findConnectionProvider,
    INSTANCE_SECURITY_SETTING_KEY,
    instanceSecuritySchema,
    phishingResistantApplies,
    type PhishingResistantScope,
    type SecondFactor,
    type SignInMethod
} from "@polaris/core";

/** What a request said about the browser making it, in the shape every device
 *  record here is written from. */
function requestOrigin(headers: Headers | undefined): DeviceOrigin {
    const source = headers ?? new Headers();
    return {
        userAgent: originUserAgent(source),
        userAgentBrands: originUserAgentBrands(source),
        userAgentPlatform: originUserAgentPlatform(source),
        ip: originIp(source),
        host: originHost(source)
    };
}

/**
 * Session lifetime: 30 days from the last renewal, renewed at most once per day.
 * A session in use never runs out - somebody who opens Polaris once a month stays
 * signed in, the way a chat app keeps you - and one left alone for a month ends.
 * The renewal happens in the browser (`SessionKeeper`), because it is the only
 * place the new cookie can be handed back. Exported so the compliance evidence
 * reports the lifetime this instance actually runs.
 */
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30;
export const SESSION_UPDATE_AGE = 60 * 60 * 24;

/** The shortest password an account may set, reported by the same evidence. */
export const MIN_PASSWORD_LENGTH = 10;

/**
 * WebAuthn binds a credential to one relying party. On the published host, and
 * on every host it lists at `/.well-known/webauthn` for a browser that can read
 * that list (Related Origin Requests), the relying party is the published host,
 * so one passkey works on all of them. Anywhere else - a browser without the
 * feature, a host the list cannot hold - it follows the address the request
 * arrived on, as it always did, and a credential made there works there only.
 * `relyingParty` is which of the two this instance was built for
 * (`resolvePasskeyHere`); the origin stays pinned to the address either way.
 *
 * The address is checked against the trusted list before it reaches here; an
 * address that cannot be a relying party at all - a bare IP - leaves the plugin
 * unregistered, so its endpoints are absent rather than failing halfway.
 *
 * Two things are decided inside the ceremony rather than after it. A credential
 * is stored named, and named something the account is not already using, since
 * the name is the only handle a person has on it when they come to take one away
 * - "Unnamed passkey" three times over is a list nobody can act on. A name the
 * person typed is refused when it repeats one; a credential that arrives without
 * one is named by `namePasskey` and numbered until it is unlike the rest. And each
 * assertion stamps the credential it used, so a passkey nobody recognizes can be
 * told apart from one that has simply been forgotten.
 */
function passkeyPlugin(
    address: string,
    appOrigins: readonly string[] = [],
    relyingParty?: string,
    namePasskey?: AuthOptions["namePasskey"]
): BetterAuthPlugin | null {
    const rpID = relyingParty ?? passkeyRelyingPartyId(address);
    if (!rpID) return null;
    return passkey({
        rpID,
        rpName: "Polaris",
        // Pinned rather than left for the client to supply: an origin the caller
        // chooses is an origin an attacker chooses. The port rides along, since
        // it is part of the origin the browser reports. The phone app's WebView
        // makes passkeys as the app, so what it reports is the app's own origin
        // (`android:apk-key-hash:...`), accepted only for the certificates this
        // instance's asset links already vouch for.
        origin: [...origins(address), ...appOrigins],
        registration: {
            afterVerification: async ({ ctx, user, verification }) =>
                nameNewPasskey(
                    user.id,
                    (ctx.body as { name?: unknown })?.name,
                    passkeyNamingInput(ctx.headers, verification.registrationInfo?.aaguid),
                    namePasskey
                )
        },
        authentication: {
            afterVerification: async ({ ctx, clientData }) => {
                await refuseDisabledPasskey(clientData.id);
                await stampPasskeyUse(clientData.id, requestOrigin(ctx?.headers));
            }
        }
    }) as BetterAuthPlugin;
}

/** What the app is told about a new passkey to name it: who made it, and which browser asked. */
function passkeyNamingInput(
    headers: Headers | undefined,
    aaguid: string | undefined
): Parameters<NonNullable<AuthOptions["namePasskey"]>>[0] {
    const origin = requestOrigin(headers);
    return {
        aaguid: aaguid ?? null,
        userAgent: origin.userAgent ?? null,
        userAgentBrands: origin.userAgentBrands ?? null,
        userAgentPlatform: origin.userAgentPlatform ?? null
    };
}

/**
 * The name a credential about to be written is stored under. A typed one is left
 * to the plugin, once it passed; without one the app's `namePasskey` names it,
 * numbered until it repeats none of the account's.
 */
export async function nameNewPasskey(
    userId: string,
    supplied: unknown,
    origin: Parameters<NonNullable<AuthOptions["namePasskey"]>>[0],
    namePasskey: AuthOptions["namePasskey"]
): Promise<{ name: string } | undefined> {
    if (supplied || !namePasskey) {
        await assertPasskeyNameFree(userId, supplied);
        return undefined;
    }
    const base = await namePasskey(origin);
    return { name: numberedPasskeyName(base, await passkeyNameKeys(userId)) };
}

/**
 * Refuse a passkey that arrives unnamed, or named what another of the account's
 * passkeys is already called.
 *
 * Runs before the row is written, so a refusal leaves nothing behind. The
 * comparison ignores case and surrounding space, because two credentials called
 * "iPhone" and "iphone " are two entries a person reading the list cannot tell
 * apart, which is the only thing the rule is protecting.
 *
 * The screen checks the same thing as the field is typed. This is the check that
 * counts: the ceremony is reachable without it.
 */
async function assertPasskeyNameFree(userId: string, supplied: unknown): Promise<void> {
    const name = typeof supplied === "string" ? supplied.trim() : "";
    if (!name)
        throw new APIError("BAD_REQUEST", { message: "Name this passkey before adding it." });
    if (name.length > PASSKEY_NAME_MAX) {
        throw new APIError("BAD_REQUEST", {
            message: `Keep the name under ${PASSKEY_NAME_MAX} characters.`
        });
    }
    if ((await passkeyNameKeys(userId)).has(passkeyNameKey(name))) {
        throw new APIError("BAD_REQUEST", {
            message: "One of your passkeys is already called that."
        });
    }
}

/**
 * The names the account's passkeys hold, as they are compared. In the
 * application rather than by the database: an account holds a handful of these,
 * and a case-insensitive match is one of the few things the two engines this
 * schema targets do not spell the same way.
 */
async function passkeyNameKeys(userId: string): Promise<Set<string>> {
    const rows = await prisma.passkey.findMany({ where: { userId }, select: { name: true } });
    return new Set(rows.flatMap((row) => (row.name ? [passkeyNameKey(row.name)] : [])));
}

/**
 * Refuse a sign-in by a passkey its owner turned off. Runs after the signature
 * verified and before the session is made, so the refusal costs the holder the
 * key itself and nothing is written for the attempt.
 */
export async function refuseDisabledPasskey(credentialId: string): Promise<void> {
    const row = await prisma.passkey.findFirst({
        where: { credentialID: credentialId },
        select: { disabledAt: true }
    });
    if (row?.disabledAt) {
        throw new APIError("UNAUTHORIZED", {
            message:
                "This passkey is turned off. Sign in another way, or turn it back on under Security.",
            code: "PASSKEY_DISABLED"
        });
    }
}

/**
 * Note that a credential has just proved a sign-in.
 *
 * Identified by the credential the browser presented, which better-auth has
 * already matched against a stored row and verified the signature of by the time
 * this runs - so it names exactly one passkey and only after that passkey worked.
 *
 * Never fails the sign-in. Somebody is being let in on a credential that
 * verified; a date that could not be written is not a reason to refuse them.
 */
async function stampPasskeyUse(credentialId: string, origin: DeviceOrigin): Promise<void> {
    const now = new Date();
    await prisma.passkey
        .updateMany({ where: { credentialID: credentialId }, data: { lastUsedAt: now } })
        .catch((error: unknown) => console.error("passkey use not recorded:", error));
    await backfillPasskeyOrigin(credentialId, origin, now).catch((error: unknown) =>
        console.error("passkey origin not recorded:", error)
    );
}

/**
 * Fill in where a passkey was used from, on a row that never recorded where it was
 * added. Only rows with no browser on record are touched - the condition is in the
 * update itself, so two sign-ins racing write once and a recorded origin is never
 * overwritten - and `originSeenAt` marks the facts as first seen on use, so the
 * screen does not pass them off as the registration.
 */
export async function backfillPasskeyOrigin(
    credentialId: string,
    origin: DeviceOrigin,
    at: Date
): Promise<void> {
    if (!origin.userAgent) return;
    const { count } = await prisma.passkey.updateMany({
        where: { credentialID: credentialId, userAgent: null },
        data: {
            userAgent: origin.userAgent,
            userAgentBrands: origin.userAgentBrands ?? null,
            userAgentPlatform: origin.userAgentPlatform ?? null,
            originSeenAt: at
        }
    });
    // An address recorded at registration is kept; only a missing one is filled.
    if (count > 0 && origin.ip) {
        await prisma.passkey.updateMany({
            where: { credentialID: credentialId, ip: null },
            data: { ip: origin.ip }
        });
    }
}

/**
 * The two-factor plugin, with the code-by-message provider registered only when
 * the app supplied a way to deliver one. Left out, its endpoints do not exist,
 * so a build that cannot send never advertises a method it would fail at.
 *
 * The method the user picked arrives as a request header rather than in the body:
 * the send-otp endpoint validates its body against a fixed shape of its own and
 * would drop an extra field. It is only a routing hint - the delivery callback
 * checks it against what the account actually accepts before sending anywhere.
 */
function twoFactorPlugin(options: AuthOptions): BetterAuthPlugin {
    const send = options.sendTwoFactorCode;
    if (!send) return describeTrustedDevices(gateOtherSignIns(twoFactor({ issuer: "Polaris" })));
    return gateCodeSends(
        options,
        describeTrustedDevices(
            gateOtherSignIns(
                twoFactor({
                    issuer: "Polaris",
                    otpOptions: {
                        period: TWO_FACTOR_CODE_TTL_MINUTES,
                        allowedAttempts: TWO_FACTOR_CODE_ATTEMPTS,
                        // The code is a short-lived, low-entropy secret; store it the
                        // way any other one is rather than in the clear next to the
                        // account it opens.
                        storeOTP: "hashed",
                        sendOTP: async ({ user, otp }, ctx) => {
                            const requested = ctx?.headers?.get(TWO_FACTOR_METHOD_HEADER) ?? null;
                            const result = await send({
                                userId: user.id,
                                requested,
                                code: otp,
                                headers: ctx?.headers ?? undefined
                            });
                            // better-auth answers send-otp the same way whether or not
                            // this callback managed anything, so a failure is only ever
                            // recorded here. Telling the caller would say which methods
                            // an account has, to somebody who has not finished proving
                            // who they are.
                            if (result.error)
                                console.error("two-factor code not sent:", result.error);
                        }
                    }
                })
            )
        )
    );
}

/** The path a sent second-factor code is asked for on. */
const SEND_OTP_PATH = "/two-factor/send-otp";

/**
 * Refuse a code request before better-auth acts on it.
 *
 * better-auth writes the new code before it calls `sendOTP`, so a request turned
 * away there has already replaced the code the person is holding with one that
 * never left. Throttling has to happen here instead, where a refusal leaves the
 * code already sent working.
 */
function gateCodeSends(options: AuthOptions, plugin: BetterAuthPlugin): BetterAuthPlugin {
    const gate = options.gateTwoFactorSend;
    if (!gate) return plugin;
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            before: [
                ...(plugin.hooks?.before ?? []),
                {
                    matcher: (context) => context.path === SEND_OTP_PATH,
                    handler: createAuthMiddleware(async (ctx) => {
                        const refusal = await gate({ headers: ctx.headers ?? new Headers() });
                        if (refusal) {
                            throw new APIError("TOO_MANY_REQUESTS", {
                                message: refusal.message,
                                retryAfterSeconds: refusal.retryAfterSeconds
                            });
                        }
                    })
                }
            ]
        }
    };
}

/** What every Polaris cookie is named under. Also the value handed to better-auth
 *  as its cookiePrefix; the two must not drift, so there is one of them. */
const COOKIE_PREFIX = hostCookies.AUTH_COOKIE_PREFIX;

/** better-auth's own name for the cookie naming a remembered browser's pass. */
const TRUST_DEVICE_COOKIE = "trust_device";

/** better-auth's own name for the cookie holding a pending two-factor challenge. */
const TWO_FACTOR_COOKIE = "two_factor";

/**
 * That cookie as it can appear in a jar: under its stem, which is what
 * `readWireCookies` hands every translated request, and the `__Host-` and
 * `__Secure-` names an untranslated one still carries (strongest first).
 * Exported because the account page resolves which pass the browser holds from
 * the request's own cookies, outside better-auth's request handling.
 */
export const TRUST_DEVICE_COOKIE_NAMES = [
    `${hostCookies.HOST_PREFIX}${COOKIE_PREFIX}.${TRUST_DEVICE_COOKIE}`,
    `${COOKIE_PREFIX}.${TRUST_DEVICE_COOKIE}`,
    `${hostCookies.SECURE_PREFIX}${COOKIE_PREFIX}.${TRUST_DEVICE_COOKIE}`
] as const;

/** The two challenge answers that name themselves. The third - a code Polaris
 *  sent - is named by the channel it went out on, which is settled where it is
 *  sent rather than here. */
const SECOND_FACTOR_BY_PATH: ReadonlyMap<string, SecondFactor> = new Map([
    ["/two-factor/verify-totp", "totp"],
    ["/two-factor/verify-backup-code", "backup-code"]
] as const);

/** Where a sent code is checked. */
const VERIFY_OTP_PATH = "/two-factor/verify-otp";

/** The paths that can hand a browser a pass, by answering the challenge. */
const TWO_FACTOR_VERIFY_PATHS: ReadonlySet<string> = new Set([
    ...SECOND_FACTOR_BY_PATH.keys(),
    VERIFY_OTP_PATH
]);

/**
 * Whether a sign-in on this path has the challenge standing in front of it -
 * which is the same thing as whether it spends a remembered browser's pass,
 * because the pass is what the challenge steps aside for.
 *
 * Every path answers on the path alone except the connected-account one, which
 * carries the answer in its body: whether that way in owes a second step is two
 * settings and a database read away, so the app decides it and says so here (see
 * connection-sign-in.ts). Anything other than an explicit yes reads as no
 * challenge, and the endpoint is unreachable over HTTP, so the only caller that
 * can say either is Polaris itself.
 *
 * Written as a function rather than a set because the emailed-link path is
 * declared further down, next to the hook that widened the challenge to cover it.
 */
function challengedSignIn(path: string, body: unknown): boolean {
    if (path === CONNECTION_SIGN_IN_PATH) {
        return (body as { challenge?: unknown } | undefined)?.challenge === true;
    }
    return path === "/sign-in/email" || CHALLENGED_SIGN_IN_PATHS.has(path);
}

/**
 * Record what a remembered browser was, so the account can list its devices
 * rather than being told a number.
 *
 * A pass is a verification row holding a random identifier, the user id and an
 * expiry - nothing that would let anybody tell one device from another. So
 * Account > Security could offer only "you have three, forget all three", which
 * is the wrong control for the case it exists for: a phone that was lost is one
 * device, and ending the pass on it should not end it on the laptop as well.
 *
 * Two moments to catch. Answering the challenge with "remember this device"
 * mints a pass, and every later sign-in that the pass admits rotates it - old
 * identifier deleted, new one written - so a description that did not follow the
 * rotation would come off the first time the device was used.
 *
 * Both run after better-auth's own handling, and read the pass out of the
 * request cookie, which better-auth does not modify. Neither can fail the
 * request: a sign-in that worked must not be undone because a label could not be
 * written.
 */
function describeTrustedDevices(plugin: BetterAuthPlugin): BetterAuthPlugin {
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            after: [
                ...(plugin.hooks?.after ?? []),
                {
                    matcher: (context) =>
                        TWO_FACTOR_VERIFY_PATHS.has(context.path ?? "") ||
                        challengedSignIn(context.path ?? "", context.body),
                    handler: createAuthMiddleware(async (ctx) => {
                        // Null while a challenge is still in flight: the sign-in
                        // handler creates a session and the two-factor hook takes
                        // it back again, which is the case with no device yet.
                        const user = ctx.context.newSession?.user;
                        if (!user) return;
                        const origin = requestOrigin(ctx.headers);

                        if (TWO_FACTOR_VERIFY_PATHS.has(ctx.path)) {
                            // The only thing that mints a pass. Anything else on
                            // these paths is somebody proving themselves without
                            // asking to be remembered.
                            if (
                                (ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice !==
                                true
                            )
                                return;
                            await recordTrustedDevice(user.id, origin);
                            return;
                        }

                        // A rotation only happens for an account that has the
                        // challenge armed; for any other, a cookie left over from
                        // before is not a pass and better-auth ignored it.
                        if ((user as { twoFactorEnabled?: unknown }).twoFactorEnabled !== true)
                            return;
                        const cookie = ctx.context.createAuthCookie(TRUST_DEVICE_COOKIE);
                        // False is a cookie whose signature did not check out,
                        // which better-auth treats as no cookie at all.
                        const held = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
                        const previous = typeof held === "string" ? held.split("!")[1] : undefined;
                        if (previous) await followTrustedDevice(user.id, previous, origin);
                    })
                }
            ]
        }
    };
}

/**
 * Hold a remembered browser to the security profile the account is held to.
 *
 * better-auth honors a pass for thirty days and renews it on every sign-in it
 * admits, so on its own "remember this device" never ends. Before a challenged
 * sign-in runs, a pass older than the profile allows - counted from when the
 * second step was last answered on that browser - is spent, and the sign-in asks
 * for the second step as it would on any other browser. Nothing is signed out:
 * this only ever turns a skipped step back into an asked one, at a sign-in.
 *
 * An account that always asks for the second step spends every pass that way,
 * and answering its challenge never mints a new one: a "remember this device"
 * sent anyway - the screen hides the box, a hand-made request need not - is
 * turned off before better-auth reads it.
 */
export function boundTrustedDevices(plugin: BetterAuthPlugin): BetterAuthPlugin {
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            before: [
                ...(plugin.hooks?.before ?? []),
                {
                    matcher: (context) => challengedSignIn(context.path ?? "", context.body),
                    handler: createAuthMiddleware(async (ctx) => {
                        const cookie = ctx.context.createAuthCookie(TRUST_DEVICE_COOKIE);
                        const held = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
                        const identifier =
                            typeof held === "string" ? held.split("!")[1] : undefined;
                        if (identifier) await spendOutlivedTrustedPass(identifier);
                    })
                },
                {
                    matcher: (context) =>
                        TWO_FACTOR_VERIFY_PATHS.has(context.path ?? "") &&
                        (context.body as { trustDevice?: unknown } | undefined)?.trustDevice ===
                            true,
                    handler: createAuthMiddleware(async (ctx) => {
                        const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
                        const challenge = await ctx.getSignedCookie(
                            cookie.name,
                            ctx.context.secret
                        );
                        // No challenge is better-auth's own refusal to make; leave it to it.
                        if (typeof challenge !== "string" || !challenge) return;
                        if (!(await refusesRememberedDevice(challenge))) return;
                        return {
                            context: { body: { ...(ctx.body as object), trustDevice: false } }
                        };
                    })
                }
            ]
        }
    };
}

/**
 * Signing in by scanning the QR code on the sign-in screen, on better-auth's
 * device-authorization plugin (RFC 8628). The waiting screen holds a device code
 * and polls with it; the phone that scans holds the short user code and answers.
 *
 * Every one of its endpoints is sealed off from the network (see sealDeviceFlow):
 * this is not a public device flow, it is one screen of Polaris talking to
 * another, and the rules that make it safe - who may open a code, how often, and
 * the quick-unlock PIN that has to be typed to allow one - live in Polaris's own
 * actions. An endpoint reachable over HTTP would be a way around all three.
 */
function deviceAuthorizationPlugin(): BetterAuthPlugin {
    return sealDeviceFlow(
        deviceAuthorization({
            expiresIn: `${QR_SIGN_IN_TTL_SECONDS}s`,
            interval: `${QR_SIGN_IN_POLL_SECONDS}s`,
            validateClient: (clientId) => clientId === QR_SIGN_IN_CLIENT_ID
        }) as BetterAuthPlugin
    );
}

/** The paths the device flow answers on, all of them Polaris-internal. */
const DEVICE_PATHS: ReadonlySet<string> = new Set([
    "/device/code",
    "/device",
    "/device/approve",
    "/device/deny",
    "/device/token"
]);

/** Where the approved exchange hands back a session for the waiting browser. */
const DEVICE_TOKEN_PATH = "/device/token";

/**
 * Close the device flow to the network, and make the exchange that ends it issue
 * a session cookie.
 *
 * Both hooks exist because the plugin is built for a different shape of client
 * than this one. It expects a TV or a CLI: anybody may ask for a code, approving
 * needs nothing but a session, and the exchange hands back a bearer token. Here
 * the same three steps are Polaris's own screens, so a code is opened by the
 * sign-in page under a rate limit, an approval costs the quick-unlock PIN, and
 * what the browser needs at the end is the cookie every other sign-in leaves.
 *
 * `ctx.request` is set only when a request arrived over HTTP; a server-side
 * `auth.api` call leaves it undefined, which is what separates Polaris's actions
 * from anything else. The plugin uses the same distinction itself for its
 * client-request switch, so it is the library's own line rather than one drawn
 * here.
 */
function sealDeviceFlow(plugin: BetterAuthPlugin): BetterAuthPlugin {
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            before: [
                ...(plugin.hooks?.before ?? []),
                {
                    matcher: (context) => DEVICE_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async (ctx) => {
                        if (!ctx.request) return;
                        throw new APIError("NOT_FOUND", { message: "Not found" });
                    })
                }
            ],
            after: [
                ...(plugin.hooks?.after ?? []),
                {
                    matcher: (context) => context.path === DEVICE_TOKEN_PATH,
                    handler: createAuthMiddleware(async (ctx) => {
                        // Only set on the one exchange that found an approved
                        // code; every other outcome throws before reaching here.
                        const issued = ctx.context.newSession;
                        if (issued) await setSessionCookie(ctx, issued);
                    })
                }
            ]
        }
    };
}

export { MAGIC_LINK_VERIFY_PATH };

/**
 * The sign-ins better-auth's own plugin does not watch, and that raise the
 * second-factor challenge regardless of what anybody has configured.
 *
 * One entry, and it is the one that stands in for the password without anything
 * standing behind it: an emailed link proves a mailbox and nothing else, so an
 * account whose mail is read is an account that is entered. The connected-account
 * path is challenged on the same hook but decides per sign-in (see
 * challengedSignIn), because the account it defers to has gates of its own.
 */
// The OPAQUE password sign-in is challenged exactly like `/sign-in/email`.
const CHALLENGED_SIGN_IN_PATHS: ReadonlySet<string> = new Set([
    MAGIC_LINK_VERIFY_PATH,
    OPAQUE_SIGN_IN_PATH
]);

/**
 * Make those sign-ins raise the second-factor challenge too.
 *
 * better-auth's two-factor plugin only watches the credential sign-in paths, so
 * on its own an emailed link hands an account with an armed authenticator a full
 * session - no password and no code - which makes the mailbox a single point of
 * failure for exactly the accounts that asked for it not to be. The hook's own
 * handler is path-agnostic (it takes back the session the endpoint just created,
 * then starts the challenge), so covering another path is a matter of widening
 * what it matches; reimplementing the challenge here instead would leave two
 * copies of it to drift apart.
 *
 * A version of better-auth that moved the hook throws at start-up rather than
 * quietly reopening the path - this is the only thing closing it, and the shape
 * it depends on is pinned by a test.
 */
function gateOtherSignIns(plugin: BetterAuthPlugin): BetterAuthPlugin {
    const hooks = plugin.hooks?.after ?? [];
    const signIn = hooks.find((hook) => hook.matcher({ path: "/sign-in/email" } as never));
    if (!signIn) {
        throw new Error(
            "better-auth's two-factor plugin no longer gates sign-in where Polaris expects it"
        );
    }
    const matches = signIn.matcher;
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            after: hooks.map((hook) =>
                hook === signIn
                    ? {
                          ...hook,
                          matcher: (context) =>
                              matches(context) || challengedSignIn(context.path ?? "", context.body)
                      }
                    : hook
            )
        }
    };
}

/** The paths that end a sign-in by issuing a session, and what each one proves
 *  about the person who reached it. */
const SIGN_IN_METHOD_BY_PATH: ReadonlyMap<string, SignInMethod> = new Map([
    ["/sign-in/email", "password"],
    [OPAQUE_SIGN_IN_PATH, "password"],
    [MAGIC_LINK_VERIFY_PATH, "email-link"],
    ["/passkey/verify-authentication", "passkey"],
    [DEVICE_TOKEN_PATH, "qr-code"],
    ...[...ASSERTION_PATHS].map((path) => [path, "sso"] as const)
] as const);

/**
 * Whether a session on this path is a way in that never asked an identity
 * provider, which an enforced domain refuses: every sign-in above except the
 * provider's own, and the connected-account one unless Polaris says the person
 * came through the provider already (the desktop app finishing a browser
 * sign-in that did).
 */
export function bypassesIdentityProvider(path: string, body: unknown): boolean {
    if (path === CONNECTION_SIGN_IN_PATH) {
        return (
            (body as { identityProviderProven?: unknown } | undefined)?.identityProviderProven !==
            true
        );
    }
    return SIGN_IN_METHOD_BY_PATH.has(path) && !ASSERTION_PATHS.has(path);
}

/**
 * The service that proved a sign-in with a linked account, which is the one
 * method the path does not name on its own - one endpoint answers for every
 * provider. Read from the request the app made rather than from a lookup, and
 * checked against the catalog, so an unrecognized value reads as a sign-in with
 * no method rather than as a label nobody can place.
 */
function connectionSignInMethod(path: string, body: unknown): SignInMethod | undefined {
    if (path !== CONNECTION_SIGN_IN_PATH) return undefined;
    const provider = (body as { provider?: unknown } | undefined)?.provider;
    return typeof provider === "string" ? findConnectionProvider(provider)?.slug : undefined;
}

/**
 * Record how each sign-in proved itself, for the account's own session list.
 *
 * Registered as the instance's own after-hook rather than on a plugin, because
 * the methods it covers belong to four different ones - and because running
 * before every plugin hook is exactly what it needs: on a credential sign-in the
 * two-factor plugin takes the session back again when a challenge is due, and
 * this has to see the session while it is still there to know whose sign-in it
 * was. A better-auth that stopped running it first would cost the first factor on
 * a challenged sign-in - "authenticator app" with nothing in front of it - rather
 * than describe one wrongly, which is the direction to fail in.
 *
 * That is also why a password sign-in on an account with the challenge armed is
 * noted here as having skipped it on a remembered browser. At this point nobody
 * knows yet whether the challenge will be raised; if it is, answering it
 * overwrites this note, and if it is abandoned the note expires uncollected. The
 * only sign-in this description survives to is the one it describes.
 */
const recordSignInMethod = createAuthMiddleware(async (ctx) => {
    // Null on a wrong password, a refused code, and while a challenge is in
    // flight - all of them sign-ins that issued nothing to describe.
    const user = ctx.context.newSession?.user;
    if (!user) return;

    const method =
        SIGN_IN_METHOD_BY_PATH.get(ctx.path) ?? connectionSignInMethod(ctx.path, ctx.body);
    if (method) {
        const armed = (user as { twoFactorEnabled?: unknown }).twoFactorEnabled === true;
        // A passkey, a scanned code and a connected account this deployment does
        // not challenge are never asked for a second step, so an armed factor
        // says nothing about how they got in. The sign-ins that are challenged
        // are exactly the ones that spend a remembered browser's pass, which is
        // the same question asked from the other side.
        const challengeable = challengedSignIn(ctx.path, ctx.body);
        await noteSignIn(
            user.id,
            { method, secondFactor: challengeable && armed ? "trusted-device" : null },
            ctx.context.newSession?.session?.id ?? null
        );
        return;
    }

    const answered = SECOND_FACTOR_BY_PATH.get(ctx.path);
    if (answered) {
        await noteSecondFactor(user.id, answered);
        return;
    }
    if (ctx.path === VERIFY_OTP_PATH) await noteSentCodeAnswered(user.id);
});

/**
 * The sign-in methods beyond a password: a TOTP second factor with single-use
 * backup codes, passkeys, scanning the sign-in screen's QR code from a device
 * that is already signed in, and - on a deployment that has a mail sender -
 * sign-in by emailed link. Verification is required before the authenticator is
 * armed, so a user who mis-scans the QR cannot lock themselves out.
 *
 * Typed as the plugin base rather than left inferred: the plugin's endpoint
 * types embed better-auth's own nested zod, which this package cannot name in
 * its emitted declarations. The browser client declares the two-factor paths it
 * calls, so nothing loses type safety - the flow runs through @polaris/web's
 * auth client, not through auth.api here.
 */
function buildPlugins(
    options: AuthOptions,
    address: string,
    relyingParty?: string
): BetterAuthPlugin[] {
    const plugins: BetterAuthPlugin[] = [
        boundTrustedDevices(twoFactorPlugin(options)),
        deviceAuthorizationPlugin(),
        connectionSignInPlugin(),
        opaqueSignInPlugin(),
        samlSsoPlugin()
    ];
    const webauthn = passkeyPlugin(
        address,
        options.appOrigins?.() ?? [],
        relyingParty,
        options.namePasskey
    );
    if (webauthn) plugins.push(webauthn);
    // Registered only when the app can send at all. Whether a channel is
    // nominated right now is the send callback's business.
    if (options.sendMail) {
        plugins.push(emailLinkPlugin({ allowed: emailLinkSignInAllowed, send: options.sendMail }));
    }
    // Last, so its hook sees the session every plugin before it settled on: a
    // sign-in the second factor is still holding has none, and the QR flow's
    // cookie is only set by its own hook.
    plugins.push(deviceAccountsPlugin());
    return plugins;
}

/** Both schemes for a hostname: a deployment is reached over plain HTTP on the LAN
 *  and over HTTPS on its domain, often the same day. */
function origins(host: string): string[] {
    return [`https://${host}`, `http://${host}`];
}

export interface AuthOptions {
    /**
     * Hostnames this deployment answers on beyond the ones fixed in the
     * environment - the domains an operator configured after install.
     *
     * Resolved per request rather than at startup, because they are configured
     * while the server is running: a domain saved in the panel used to leave
     * sign-in on that domain failing with INVALID_ORIGIN until the container was
     * restarted. Supplied by the app, which owns where they are stored; failures
     * are the caller's to swallow, and cost only the extra origins.
     *
     * Given the request when there is one (the origin check), so the app can
     * trust an address that is only known from the request itself - this
     * machine's IP typed by hand. Absent where hosts are listed without one.
     */
    readonly configuredHosts?: (request?: Request) => Promise<readonly string[]>;

    /**
     * Wraps every request the catch-all route serves, so the app can refuse an
     * unauthenticated credential request (a sign-in, a mailed link) that does not
     * carry its sign-in check, and count the passwords it refuses. It decides
     * which paths it guards; anything it passes on must go through `run`.
     * Absent, requests are served as they arrive.
     */
    readonly credentialGuard?: (
        request: Request,
        run: (request: Request) => Promise<Response>
    ) => Promise<Response>;

    /**
     * Origins a passkey ceremony may also report beyond this address's own: the
     * phone app's, `android:apk-key-hash:<sha256 of its signing certificate>`,
     * which is what Android puts in the client data when the app's WebView makes
     * or uses a passkey. Only certificates the app's asset links name belong here.
     * Read when the plugins are built, like the environment it comes from.
     */
    readonly appOrigins?: () => readonly string[];

    /**
     * Asked when a password does not match its hash, before the check answers
     * no: true when the password still opens the account another way. The app
     * answers it for an account whose password was set over OPAQUE, whose hash
     * opens for nothing (docs/chat-e2ee-phase1.md, "Password flows over
     * OPAQUE"). Absent, a mismatch is a mismatch.
     */
    readonly passwordFallback?: (input: { hash: string; password: string }) => Promise<boolean>;

    /**
     * The least time, in milliseconds, a failed password check and a password
     * hash take. With a fallback that runs an Argon2id for some accounts only,
     * a wrong password would otherwise answer sooner for every other account -
     * and an unknown address, which better-auth answers with a hash, sooner
     * still. Absent, nothing is padded.
     */
    readonly passwordCheckFloorMs?: () => number;

    /**
     * Told about every session that opens, whatever the method, after it is stored,
     * except one still owed a second factor or held for another device's approval.
     * Supplied by the app so it can act on a successful sign-in - lifting a reputation
     * ban on the address it came from. Failures are logged and swallowed: a sign-in
     * never fails because something listening to it did.
     */
    readonly onSessionCreated?: (session: {
        userId: string;
        ipAddress?: string | null;
    }) => Promise<void>;

    /**
     * How to send an account message. Supplied by the app, which owns the channel
     * that carries it; omitting it is what leaves the mail-backed sign-in methods
     * unregistered, so a build that cannot send never exposes their endpoints.
     *
     * Whether a channel is actually nominated is resolved per send rather than
     * here, so an operator configuring mail does not have to restart anything.
     * Returns the reason it could not be sent rather than throwing, so a failure
     * inside better-auth's request handling never fails the whole request.
     */
    readonly sendMail?: (message: {
        to: string;
        subject: string;
        text: string;
        html?: string;
    }) => Promise<{ error?: string }>;

    /**
     * What to call a passkey that arrives without a name, from the authenticator
     * that made it and the browser that asked. Supplied by the app, which speaks
     * the reader's language; omitting it keeps a name required.
     */
    readonly namePasskey?: (input: {
        aaguid: string | null;
        userAgent: string | null;
        userAgentBrands: string | null;
        userAgentPlatform: string | null;
    }) => Promise<string>;

    /**
     * How to get a second-factor code to the person signing in. Supplied by the
     * app, which owns the channels that carry it and knows which of them the
     * account has turned on; omitting it leaves the code-by-message provider
     * unregistered, so the authenticator stays the only second factor.
     *
     * `requested` is the method the challenge screen asked for, unvalidated. The
     * implementation decides where the code actually goes and reports why it
     * could not go rather than throwing - better-auth swallows a rejection here.
     */
    readonly sendTwoFactorCode?: (input: {
        userId: string;
        requested: string | null;
        code: string;
        /** The request that asked for it, for the message to say where from. */
        headers?: Headers;
    }) => Promise<{ error?: string }>;
    /**
     * Whether a second-factor code may be asked for right now. Runs before
     * better-auth issues one, so a refusal leaves the code already sent working.
     * Returns null to allow, or what to tell the person and how long to wait.
     */
    readonly gateTwoFactorSend?: (input: {
        headers: Headers;
    }) => Promise<{ message: string; retryAfterSeconds: number } | null>;
}

/** The addresses fixed at start-up: the published one and the local-network names
 *  (homeassistant.local style), as bare hostnames - a port is not part of a
 *  relying party, and the configured domains are stored without one either. */
function fixedHosts(): string[] {
    const env = loadEnv();
    const localName = env.POLARIS_LOCAL_HOSTNAME;
    const published = passkeyRelyingPartyId(env.POLARIS_APP_URL);
    return [...(published ? [published] : []), `${localName}.local`, localName];
}

/**
 * Every hostname this deployment answers on: the fixed ones plus the domains an
 * operator configured after install. Resolved per call for the same reason the
 * trusted origins are - a domain saved in the panel has to work without a restart.
 */
async function allowedHosts(options: AuthOptions): Promise<Set<string>> {
    const configured = options.configuredHosts
        ? await options.configuredHosts().catch(() => [])
        : [];
    return new Set([...fixedHosts(), ...configured]);
}

/**
 * @param address The host the passkey relying party is bound to, as `host[:port]`.
 *                Defaults to the published app URL, which is what every caller
 *                outside the request handler wants.
 */
/** Resolves once `floorMs` has passed since `began`. */
async function paddedFrom(began: number, floorMs: number): Promise<void> {
    const left = began + floorMs - Date.now();
    if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
}

/**
 * better-auth's own hasher, unchanged, with the app's second opinion on a
 * mismatch. Every account password check better-auth or Polaris makes goes
 * through here, so one place covers all of them. A mismatch and a hash are
 * both padded to the floor, so the time taken says neither whether the
 * fallback had a record to try nor whether the address exists. A match is
 * never padded: whoever sent it already knows the password.
 */
export function passwordHasher(
    options: Pick<AuthOptions, "passwordFallback" | "passwordCheckFloorMs">
) {
    const floor = () => {
        try {
            return options.passwordCheckFloorMs?.() ?? 0;
        } catch {
            return 0;
        }
    };
    return {
        hash: async (password: string): Promise<string> => {
            const began = Date.now();
            const hash = await hashPassword(password);
            await paddedFrom(began, floor());
            return hash;
        },
        verify: async (input: { hash: string; password: string }): Promise<boolean> => {
            // A password a server action just proved over OPAQUE, once, in its own
            // scope (proven-password.ts); never padded, it was never typed here.
            if (spendProvenPassword(input)) return true;
            const began = Date.now();
            if (await verifyPassword(input)) return true;
            const opens = options.passwordFallback
                ? await options.passwordFallback(input).catch(() => false)
                : false;
            await paddedFrom(began, floor());
            return opens;
        }
    };
}

export function createAuth(options: AuthOptions = {}, address?: string, relyingParty?: string) {
    const env = loadEnv();
    const localName = env.POLARIS_LOCAL_HOSTNAME;
    // Trust the public origin plus the local-network names (homeassistant.local
    // style) so the dashboard works whether reached by domain, polaris.local, or
    // bare polaris. Deduplicated in case the app URL is already one of them.
    //
    // The loopback address is one of them. The edge routes it - the dashboard's
    // router matches any bare IPv4 host - and it is what somebody is given when
    // the local names do not resolve for them, which on Windows is the usual case
    // because writing them needs Administrator. Without it here the first sign-in
    // works (no cookie yet, so the origin is never checked) and every request
    // after it is refused as coming from somewhere else: signing out, signing in
    // again, arming a second factor, changing a password.
    const fixedOrigins = Array.from(
        new Set([
            env.POLARIS_APP_URL,
            ...origins(`${localName}.local`),
            `http://${localName}`,
            ...origins("127.0.0.1")
        ])
    );
    return betterAuth({
        appName: "Polaris",
        secret: env.POLARIS_AUTH_SECRET,
        baseURL: env.POLARIS_APP_URL,
        trustedOrigins: async (request) => {
            if (!options.configuredHosts) return fixedOrigins;
            const hosts = await options.configuredHosts(request).catch(() => []);
            return [...fixedOrigins, ...hosts.flatMap(origins)];
        },
        database: prismaAdapter(prisma, { provider: env.POLARIS_DB_PROVIDER }),
        emailAndPassword: {
            enabled: true,
            // Public registration is closed: the only paths to an account are the
            // one-time admin setup and an admin invite, both of which create the
            // user server-side (see provisionUser). Sign-in stays open.
            disableSignUp: true,
            requireEmailVerification: false,
            minPasswordLength: MIN_PASSWORD_LENGTH,
            password: passwordHasher(options)
        },
        session: {
            expiresIn: SESSION_MAX_AGE,
            updateAge: SESSION_UPDATE_AGE,
            /**
             * Off, because Polaris asks a better question in the one place this
             * was being asked.
             *
             * better-auth calls a session "fresh" for a day after it was created,
             * and the passkey plugin refuses to start a registration ceremony
             * once it is not. `createdAt` is never moved by a refresh - so a
             * phone signed in since the week it was set up is permanently stale,
             * and adding a passkey from it answers "Session is not fresh" after
             * the password has already been typed and accepted. There is nothing
             * on the screen to do about it and nothing wrong with the account.
             *
             * What that check stands for - "prove this is really you before
             * attaching a permanent way in" - is already enforced here, and
             * enforced properly: `refuseProtectedEndpoint` refuses the same two
             * endpoints unless the account password has been confirmed against
             * this session in the last few minutes. That is a proof of the
             * account rather than an accident of when it signed in, and it does
             * not go stale with the session.
             *
             * The only other endpoint behind the same middleware is better-auth's
             * `/unlink-account`, which nothing in Polaris uses: connected accounts
             * are Polaris's own and are unlinked through their own actions.
             */
            freshAge: 0
        },
        hooks: { after: recordSignInMethod },
        databaseHooks: {
            user: {
                create: {
                    // A SAML sign-in creates an account only where its provider
                    // allows it, and only for an address in that provider's
                    // domains. Every other way an account is made passes.
                    before: async (user, context) => samlSignUpAllowed(user.email, context)
                }
            },
            session: {
                create: {
                    // A domain that must use its identity provider keeps no other
                    // way in: a passkey, a scanned code, an emailed link or a
                    // connected account is refused the same way a password is.
                    before: async (session, context) => {
                        if (context?.path && bypassesIdentityProvider(context.path, context.body)) {
                            await refuseSessionForEnforcedDomain(session.userId);
                        }
                    },
                    after: async (session, context) => {
                        if (!options.onSessionCreated) return;
                        try {
                            if (await sessionUnproven(session, context?.path, context?.body))
                                return;
                            await options.onSessionCreated({
                                userId: session.userId,
                                ipAddress: session.ipAddress ?? null
                            });
                        } catch (error) {
                            console.error("polaris: a sign-in listener failed:", error);
                        }
                    }
                }
            }
        },
        plugins: buildPlugins(options, address ?? new URL(env.POLARIS_APP_URL).host, relyingParty),
        user: {
            additionalFields: {
                // Server-only flag; never accepted from client input.
                isAdmin: { type: "boolean", required: false, defaultValue: false, input: false },
                // Unique handle, set server-side during setup/invite provisioning.
                username: { type: "string", required: false, input: false }
            }
        },
        advanced: {
            cookiePrefix: COOKIE_PREFIX,
            // Always the bare names inside: the prefix a cookie goes out under
            // depends on the request (`__Host-` over HTTPS, the bare name on the
            // LAN, `__Secure-` where POLARIS_SECURE_COOKIES asks for it) and is
            // applied at the boundary - `handle` below for better-auth's own
            // responses, `@polaris/core/host-cookies` for everything else.
            useSecureCookies: false,
            // The id columns are native uuid; better-auth generates the ids for its
            // own tables (User/Session/Account/Verification), so emit UUIDs here to
            // match. App-owned tables get UUIDv7 from the Prisma @default.
            database: { generateId: () => randomUUID() }
        }
    });
}

export type Auth = ReturnType<typeof createAuth>;

/** How many address-bound instances to keep. The names a deployment answers on
 *  are few and fixed by its configuration; the cap is only there so a forged Host
 *  header cannot make the process hold on to an unbounded number of them. */
const MAX_RELYING_PARTIES = 32;

export interface RequestAuth {
    /** The shared instance, bound to the published address. Session reads, server
     *  actions, and anything else that is not a WebAuthn ceremony use this. */
    readonly auth: Auth;

    /** Serve one better-auth request with the instance for the address it arrived
     *  on. This is what the catch-all route exports. */
    readonly handle: (request: Request) => Promise<Response>;

    /** The relying party and origins a passkey assertion made on this request's
     *  address is checked against, or null when the address is not one this
     *  deployment trusts or could never hold a passkey - the same rule the
     *  sign-in ceremony follows. For the step-up that is not a better-auth
     *  ceremony (`passkey-step-up`). */
    readonly passkeyCeremony: (headers: Headers) => Promise<PasskeyCeremony | null>;

    /** Where a passkey stands on this request's address (`resolvePasskeyHere`). */
    readonly passkeyHere: (headers: Headers) => Promise<PasskeyHere | null>;

    /** The main host and the origins it lists at `/.well-known/webauthn`, read
     *  from the live host list on every call. */
    readonly relatedOrigins: () => Promise<RelatedOrigins>;
}

/**
 * A better-auth handler whose passkey relying party follows the address in the
 * request, so a passkey can be registered and used on whichever of this
 * deployment's names the browser is actually on.
 *
 * The address is only believed when it names a host already trusted for origins -
 * a Host header is the caller's to set - and an unrecognized one falls back to the
 * published address, which is what every non-WebAuthn endpoint would have used
 * anyway. Instances are cached because building one is not free.
 */
export function createRequestAuth(options: AuthOptions = {}): RequestAuth {
    const shared = createAuth(options);
    const published = new URL(loadEnv().POLARIS_APP_URL).host;
    const byAddress = new Map<string, Auth>();

    function instanceFor(here: PasskeyHere | null): Auth {
        // The shared instance is already bound to the published address, which is
        // the address most requests arrive on.
        if (!here || (here.address === published && here.rpID === here.own)) return shared;
        const key = `${here.address} ${here.rpID}`;
        const cached = byAddress.get(key);
        if (cached) return cached;
        if (byAddress.size >= MAX_RELYING_PARTIES) return shared;
        const instance = createAuth(options, here.address, here.rpID);
        byAddress.set(key, instance);
        return instance;
    }

    const secureFallback = loadEnv().POLARIS_SECURE_COOKIES;

    return {
        auth: shared,
        handle: (incoming) => serveOnTheWire(incoming, secureFallback, answer),
        passkeyCeremony: async (headers) => {
            const here = await resolvePasskeyHere({ headers }, options);
            if (!here) return null;
            return {
                rpID: here.rpID,
                // A passkey made on this address before keeps answering under it.
                rpIDs: [...new Set([here.rpID, here.own])],
                origins: [...origins(here.address), ...(options.appOrigins?.() ?? [])]
            };
        },
        passkeyHere: (headers) => resolvePasskeyHere({ headers }, options),
        relatedOrigins: () => relatedOriginsFor(options)
    };

    async function answer(request: Request): Promise<Response> {
        const refusal = await refuseProtectedEndpoint(shared, request);
        if (refusal) return refusal;
        const serve = async (incoming: Request): Promise<Response> => {
            const here = await resolvePasskeyHere(incoming, options);
            const response = await instanceFor(here).handler(incoming);
            await closeKeyRecovery(incoming, response);
            return here
                ? recordPasskeyOrigin(incoming, response, here.address, here.rpID)
                : response;
        };
        return options.credentialGuard ? options.credentialGuard(request, serve) : serve(request);
    }
}

/**
 * The better-auth endpoints that change what protects an account, rather than
 * using it.
 *
 * These are the ones the account page's own actions have no say over: the
 * ceremony that attaches a passkey, the ones that rename or remove one, and
 * arming or dropping the authenticator. Everything equivalent that goes through
 * a server action is guarded there; this is the same rule applied where the
 * browser talks to better-auth directly.
 *
 * Minting backup codes is listed even though Polaris asks for them through a
 * server action that already refuses a waiting device: the route stays reachable
 * from the browser, and a set of codes is a set of ways in whichever way it was
 * asked for.
 */
const PROTECTED_ENDPOINTS: ReadonlySet<string> = new Set([
    "/passkey/generate-register-options",
    "/passkey/verify-registration",
    "/passkey/delete-passkey",
    "/passkey/update-passkey",
    "/two-factor/enable",
    "/two-factor/disable",
    "/two-factor/generate-backup-codes"
]);

/**
 * The endpoints a session may not call until the dashboard has cleared it: the
 * protected ones above, and the ones that end other sessions or change the
 * password.
 *
 * Those are the dashboard's own gates, and better-auth knows nothing of them. A
 * sign-in held for another device's approval, or a screen the inactivity timer
 * locked, has a perfectly good better-auth session - and from it, somebody
 * holding only the password could arm an authenticator of their own (which
 * replaces the session with one the approval gate no longer applies to), or end
 * every approved session so that nobody is left to approve anything. Each of
 * those turned the approval gate into a formality. Polaris itself changes none
 * of this through these routes - its screens use server actions, which run the
 * full guard - so refusing them to an uncleared session costs nothing.
 */
const CLEARED_ONLY_ENDPOINTS: ReadonlySet<string> = new Set([
    ...PROTECTED_ENDPOINTS,
    "/change-password",
    "/change-email",
    "/update-user",
    "/delete-user",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
    "/unlink-account"
]);

/**
 * The better-auth endpoints that reach another device or take a way in away:
 * the same moves the account page's server actions hold behind "confirm it is
 * you first" (`stepUpRefusal(user, "device-security")` in apps/web). Polaris's
 * own screens never call these routes, so without this a stolen session that is
 * still signed in could skip the gate by calling better-auth directly and sign
 * its owner out everywhere or remove their passkeys.
 */
const STEP_UP_ENDPOINTS: ReadonlySet<string> = new Set([
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
    "/passkey/delete-passkey"
]);

/** The grant purpose those server actions check (`STEP_UP_PURPOSES` in apps/web). */
const DEVICE_SECURITY_PURPOSE = "device-security";

/** Whether this session proved itself for the device moves a moment ago. */
async function deviceStepUpGranted(userId: string, sessionId: string): Promise<boolean> {
    const row = await prisma.stepUpGrant.findUnique({
        where: { sessionId_purpose: { sessionId, purpose: DEVICE_SECURITY_PURPOSE } },
        select: { userId: true, expiresAt: true }
    });
    return row !== null && row.userId === userId && row.expiresAt.getTime() > Date.now();
}

/**
 * Whether the dashboard would turn this session away right now: held for
 * approval, refused, locked, held for a passkey by the new-device rule, or still
 * owing factors its account's second-factor policy asks for (`stepUp`, which
 * also covers the moment that is being decided).
 *
 * A session the dashboard has never seen has no state row yet, and is judged the
 * way the guard will judge it on its first page: held when the account asks for
 * approval, has no second factor to ask instead, and has another signed-in
 * device to ask it of. Mirrors `createSessionState` in the app's session guard,
 * which this package cannot import.
 *
 * With `holdUnseenChallenged`, an unseen session of an account that has a second
 * factor is held too: whether its sign-in owes more factors is decided by the
 * guard from the account's policy, which only the app can read, and until it has
 * been decided the session must not be able to disarm the very factors it may
 * still owe. The dashboard's first page decides it, so a real sign-in never
 * notices.
 */
async function sessionHeldBack(
    userId: string,
    sessionId: string,
    twoFactorEnabled: boolean,
    holdUnseenChallenged = false
): Promise<boolean> {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: {
            approval: true,
            lockedAt: true,
            stepUp: true,
            newDeviceRule: true,
            signInMethod: true
        }
    });
    if (state) {
        return (
            state.approval !== "approved" ||
            state.lockedAt !== null ||
            state.stepUp !== null ||
            (state.newDeviceRule === "passkey" && state.signInMethod !== "passkey")
        );
    }
    if (twoFactorEnabled) return holdUnseenChallenged;
    const security = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { requireLoginApproval: true }
    });
    if (security?.requireLoginApproval !== true) return false;
    const approver = await prisma.sessionState.findFirst({
        where: {
            userId,
            approval: "approved",
            stepUp: null,
            newDeviceRule: null,
            sessionId: { not: sessionId },
            session: { expiresAt: { gt: new Date() } }
        },
        select: { sessionId: true }
    });
    return approver !== null;
}

/**
 * Whether the instance requires this account to sign in with a passkey or a
 * security key and this session was opened some other way. Mirrors
 * `owesPhishingResistantSignIn` in the app, which this package cannot import;
 * a policy that cannot be read is the stored defaults, which require nothing.
 */
async function owesKeySignIn(userId: string, sessionId: string): Promise<boolean> {
    if (await advancedProtectionOwesKey(userId, sessionId)) return true;
    if (await securityProfileOwesKey(userId, sessionId)) return true;
    const row = await prisma.setting.findUnique({
        where: { key: INSTANCE_SECURITY_SETTING_KEY },
        select: { value: true }
    });
    if (!row) return false;
    let scope: PhishingResistantScope = "off";
    try {
        const parsed = instanceSecuritySchema.safeParse(JSON.parse(row.value));
        if (parsed.success) scope = parsed.data.requirePhishingResistant;
    } catch {
        return false;
    }
    if (scope === "off") return false;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } });
    if (!phishingResistantApplies(scope, user?.isAdmin === true)) return false;
    return !(await sessionMeetsKeyRequirement(sessionId));
}

/**
 * Whether a session that was just stored is still short of what the sign-in asks:
 * the first-factor session the two-factor hook takes back before the second step,
 * or one held for another device's approval. Neither is a sign-in yet, so neither is
 * told to the app's listener.
 */
async function sessionUnproven(
    session: { id: string; userId: string },
    path: string | undefined,
    body: unknown
): Promise<boolean> {
    const user = await prisma.user.findUnique({
        where: { id: session.userId },
        select: { twoFactorEnabled: true }
    });
    const twoFactorEnabled = user?.twoFactorEnabled === true;
    if (twoFactorEnabled && challengedSignIn(path ?? "", body)) return true;
    return sessionHeldBack(session.userId, session.id, twoFactorEnabled);
}

/** Registering a passkey is the one that also wants the password proved. The
 *  others already ask for it, or only ever take something away. */
const NEEDS_PASSWORD: ReadonlySet<string> = new Set([
    "/passkey/generate-register-options",
    "/passkey/verify-registration"
]);

/** A refusal in the shape a better-auth client reads an error from. */
function refused(message: string, code: string): Response {
    return new Response(JSON.stringify({ code, message }), {
        status: 403,
        headers: { "content-type": "application/json" }
    });
}

/**
 * Stop a request that would change the account's protection when this browser is
 * not entitled to: it has not proved the password, or it is a device still
 * serving the account's new-device wait.
 *
 * Adding a passkey is adding a way in, and better-auth's ceremony proves the
 * device rather than the account - so an open session left on a borrowed screen
 * was enough to attach a permanent credential to it. Asking for the password
 * first is what makes that a deliberate act. It is proved through a server action
 * beforehand and only checked here, because the ceremony's own request is the
 * browser's to shape and there is nowhere in it to carry one.
 *
 * Returns null for everything else, including every unauthenticated request:
 * better-auth refuses those itself, and answering them here would only invent a
 * second opinion about who is signed in.
 */
export async function refuseProtectedEndpoint(
    auth: Auth,
    request: Request
): Promise<Response | null> {
    const path = new URL(request.url).pathname;
    const endpoint = [...CLEARED_ONLY_ENDPOINTS].find((known) => path.endsWith(known));
    if (!endpoint) return null;

    // No renewal here: this runs before better-auth's own handler, and a cookie
    // renewed on a response nobody sends back is a session whose cookie runs out.
    const session = await auth.api
        .getSession({ headers: request.headers, query: { disableRefresh: true } })
        .catch(() => null);
    if (!session) return null;

    const twoFactorEnabled =
        (session.user as { twoFactorEnabled?: unknown }).twoFactorEnabled === true;
    if (await sessionHeldBack(session.user.id, session.session.id, twoFactorEnabled, true)) {
        return refused(
            "This sign-in has not been let in yet. Open Polaris to finish signing in first.",
            "SESSION_NOT_CLEARED"
        );
    }
    // The instance requires this account to sign in with a passkey or a security
    // key, and this session was opened some other way: the dashboard holds it on
    // the security-key screen, and these doors are held the same, or a phished
    // password could remove the keys, disarm the second factor or end the real
    // sessions from behind the screen. The one thing such a session may do is
    // register a key: the account's first, or a new one after a backup code
    // was spent here because the others are lost - which is what that screen
    // offers.
    if (await owesKeySignIn(session.user.id, session.session.id)) {
        const mayRegister =
            NEEDS_PASSWORD.has(endpoint) &&
            ((await prisma.passkey.count({
                where: { userId: session.user.id, disabledAt: null }
            })) === 0 ||
                (await keyRecoveryOpen(session.session.id)));
        if (!mayRegister) {
            return refused(
                "This Polaris requires signing in with a passkey or security key. Sign in with one first.",
                "KEY_SIGN_IN_REQUIRED"
            );
        }
    }
    if (
        STEP_UP_ENDPOINTS.has(endpoint) &&
        !(await deviceStepUpGranted(session.user.id, session.session.id))
    ) {
        return refused(
            "Confirm it is you first. Open Polaris and try again from Sessions or Security.",
            "STEP_UP_REQUIRED"
        );
    }
    if (!PROTECTED_ENDPOINTS.has(endpoint)) return null;

    // An account its owner has shut down changes nothing, by any door. Checked
    // here as well as in the server actions because these endpoints are the
    // browser's to call directly, and a lockdown that only held on one of the two
    // would hold on neither.
    const security = await prisma.userSecurity.findUnique({
        where: { userId: session.user.id },
        select: { lockdownAt: true }
    });
    if (security?.lockdownAt) {
        return refused(
            "Your account is locked down. Lift it under Security before changing anything else.",
            "ACCOUNT_LOCKED_DOWN"
        );
    }

    const standing = await sessionDeviceStanding(session.user.id, session.session.id);
    if (!standing.settled) {
        return refused(newDeviceWaitMessage(standing), "NEW_DEVICE_WAITING");
    }
    if (
        NEEDS_PASSWORD.has(endpoint) &&
        !(await passwordConfirmed(session.user.id, session.session.id))
    ) {
        return refused("Confirm your password before adding a passkey.", "PASSWORD_NOT_CONFIRMED");
    }
    // Advanced protection keeps a spare, here where the browser calls it
    // directly as well as on the screen that offers it. The count and the
    // removal have to be one step, or two removals at once both see a spare,
    // so this door removes it itself instead of handing it to better-auth.
    if (
        endpoint === "/passkey/delete-passkey" &&
        (await advancedProtectionEnrolled(session.user.id))
    ) {
        return removeKeepingSpare(request, session.user.id);
    }
    return null;
}

const deletePasskeyBody = z.object({ id: z.string().min(1) });

/** better-auth's `/passkey/delete-passkey`, held to advanced protection's floor,
 *  answered the way better-auth answers it. */
async function removeKeepingSpare(request: Request, userId: string): Promise<Response> {
    const body = deletePasskeyBody.safeParse(
        await request
            .clone()
            .json()
            .catch(() => null)
    );
    if (!body.success)
        return Response.json(
            { code: "VALIDATION_ERROR", message: "Invalid body." },
            { status: 400 }
        );
    switch (await removePasskeyAboveFloor(userId, body.data.id, ADVANCED_PROTECTION_MIN_PASSKEYS)) {
        case "removed":
            return Response.json({ status: true });
        case "floor":
            return refused(
                "Advanced protection keeps at least two passkeys. Add another before removing this one.",
                "ADVANCED_PROTECTION_KEYS"
            );
        case "gone":
            return Response.json(
                { code: "PASSKEY_NOT_FOUND", message: "Passkey not found" },
                { status: 404 }
            );
        case "retry":
            return Response.json(
                {
                    code: "PASSKEY_REMOVAL_CONFLICT",
                    message: "Another change to your passkeys got there first. Try again."
                },
                { status: 409 }
            );
    }
}

/**
 * End the way a spent backup code opened to register a key, once a key is
 * registered: the code paid for one key, whatever the browser says afterwards.
 * Closed for every session of the account, since any of them holding the way
 * open is the same lost-keys recovery the new key has just answered.
 */
export async function closeKeyRecovery(request: Request, response: Response): Promise<void> {
    if (response.status !== 200) return;
    if (!new URL(request.url).pathname.endsWith("/passkey/verify-registration")) return;
    const created: unknown = await response
        .clone()
        .json()
        .catch(() => null);
    const id = (created as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return;
    try {
        const passkey = await prisma.passkey.findUnique({
            where: { id },
            select: { userId: true }
        });
        if (!passkey) return;
        await prisma.sessionState.updateMany({
            where: { userId: passkey.userId, keyRecoveryAt: { not: null } },
            data: { keyRecoveryAt: null }
        });
    } catch (error) {
        console.error("key recovery not closed:", error);
    }
}

/**
 * The `host[:port]` a request arrived on, or null when this deployment does not
 * answer on it, or it could never hold a passkey anyway.
 *
 * The header is only believed to the extent that it names a hostname already
 * trusted for origins: a Host is the caller's to set, and it decides which
 * relying party a credential is created under.
 */
export async function resolvePasskeyAddress(
    request: Pick<Request, "headers">,
    options: AuthOptions
): Promise<string | null> {
    return addressAmong(request, await allowedHosts(options));
}

/** `resolvePasskeyAddress` against a host list already read. */
function addressAmong(
    request: Pick<Request, "headers">,
    hosts: ReadonlySet<string>
): string | null {
    const header = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    const address = header?.trim().toLowerCase() ?? "";
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(address)) return null;
    const rpID = passkeyRelyingPartyId(address);
    if (!rpID) return null;
    return hosts.has(rpID) ? address : null;
}

/** The main host and the origins it publishes for its passkeys. */
export interface RelatedOrigins {
    /** The relying party every related host's passkeys are made under, or null
     *  when the published address cannot be one (an IP, or plain HTTP - the
     *  browser fetches the list over HTTPS only). */
    readonly main: string | null;
    /** What `/.well-known/webauthn` lists, in priority order. */
    readonly origins: readonly string[];
    /** Every host the instance answers on right now, the list `origins` was
     *  drawn from. */
    readonly hosts: readonly string[];
}

/** The published host, when a browser could fetch a related-origins list from
 *  it: a name, served over HTTPS on the default port. */
function mainRelyingParty(): string | null {
    const url = new URL(loadEnv().POLARIS_APP_URL);
    if (url.protocol !== "https:" || url.port) return null;
    return passkeyRelyingPartyId(url.hostname);
}

/**
 * The related-origins list as it stands now. The published host comes first in
 * the live list, then what the operator configured in the order the edge
 * publishes it, so the label limit drops the least likely names.
 */
async function relatedOriginsFor(options: AuthOptions): Promise<RelatedOrigins> {
    return relatedOriginsAmong(await allowedHosts(options));
}

function relatedOriginsAmong(live: ReadonlySet<string>): RelatedOrigins {
    const hosts = [...live];
    const main = mainRelyingParty();
    return { main, origins: main ? passkeyRelatedOrigins(main, hosts) : [], hosts };
}

/** Where a passkey stands on one request's address. */
export interface PasskeyHere {
    /** The `host[:port]` the request arrived on. */
    readonly address: string;
    /** The relying party that address is on its own. */
    readonly own: string;
    /** The published host, when it can share its passkeys (`RelatedOrigins`). */
    readonly main: string | null;
    /** Whether a passkey made under `main` can work on this address: it is the
     *  main host, a name under it, or one of the origins it lists. */
    readonly related: boolean;
    /** The relying party a ceremony on this request runs under. */
    readonly rpID: string;
}

/** Whether the browser said it can use Related Origin Requests, in the cookie
 *  it sets once it has checked (`PASSKEY_RP_COOKIE`). */
function browserCanRelate(headers: Pick<Headers, "get">): boolean {
    return (headers.get("cookie") ?? "")
        .split(";")
        .some((pair) => pair.trim() === `${PASSKEY_RP_COOKIE}=related`);
}

/**
 * The relying party a passkey ceremony on this request runs under.
 *
 * The main host's, when the address is the main host or a name under it (which
 * WebAuthn allows without the list), or one it lists and the browser said it can
 * use the list - and in either case this ceremony did not ask to stay on the address (a passkey
 * made there before: `PASSKEY_RP_HEADER: own`). The address's own otherwise -
 * what every ceremony used before, and what a browser that never set the cookie
 * still gets. The request only chooses between those two: the address has to be
 * trusted first, and the main host only counts when it lists that address.
 */
export async function resolvePasskeyHere(
    request: Pick<Request, "headers">,
    options: AuthOptions
): Promise<PasskeyHere | null> {
    // One read of the host list for both questions: it reaches the database, and
    // this runs on every request the auth route serves.
    const hosts = await allowedHosts(options);
    const address = addressAmong(request, hosts);
    const own = address ? passkeyRelyingPartyId(address) : null;
    if (!address || !own) return null;
    const { main, origins: listed } = relatedOriginsAmong(hosts);
    const underMain = main !== null && (own === main || own.endsWith(`.${main}`));
    const related = underMain || (main !== null && listed.includes(`https://${address}`));
    const relate =
        related &&
        (underMain || browserCanRelate(request.headers)) &&
        request.headers.get(PASSKEY_RP_HEADER) !== "own";
    return { address, own, main, related, rpID: relate && main ? main : own };
}
/**
 * Record where a newly registered passkey came from: the address it is bound to,
 * and the browser that created it.
 *
 * The plugin's own row carries neither. Without the address the account page
 * cannot say where a passkey works and the sign-in page cannot tell whether
 * offering one here would do anything but raise a prompt that fails. Without the
 * browser a passkey cannot be shown beside the sessions and the remembered pass
 * of the device holding it, which is what somebody deciding what to take away
 * from a device they no longer have is looking for.
 *
 * The address is read from the response rather than reported by the browser
 * afterwards, so the binding is whatever the server actually issued the
 * challenge for. The user-agent, the brands and the address the request came
 * from can only ever be what the caller claimed, which is why they are labels
 * here and nowhere near a decision.
 *
 * The name is settled here too. better-auth stores what the browser sent
 * verbatim, and the ceremony that accepted it compared a trimmed form, so
 * writing the trimmed form back is what keeps the stored name and the name the
 * uniqueness rule was applied to the same string.
 */
export async function recordPasskeyOrigin(
    request: Request,
    response: Response,
    address: string,
    relyingParty?: string
): Promise<Response> {
    if (response.status !== 200) return response;
    if (!new URL(request.url).pathname.endsWith("/passkey/verify-registration")) return response;
    const created: unknown = await response
        .clone()
        .json()
        .catch(() => null);
    const id = (created as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return response;
    const name = (created as { name?: unknown }).name;
    await prisma.passkey
        .update({
            where: { id },
            data: {
                rpId: relyingParty ?? passkeyRelyingPartyId(address),
                userAgent: originUserAgent(request.headers) ?? null,
                userAgentBrands: originUserAgentBrands(request.headers) ?? null,
                userAgentPlatform: originUserAgentPlatform(request.headers) ?? null,
                ip: originIp(request.headers) ?? null,
                ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {})
            }
        })
        // The passkey exists and works either way; only the label for it is lost,
        // so this must not turn a successful registration into a failed request.
        .catch((error: unknown) => console.error("passkey origin not recorded:", error));
    return response;
}

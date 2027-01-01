/**
 * Signing in through a SAML identity provider (Okta, Entra ID, Google
 * Workspace, Keycloak and the like).
 *
 * The SAML work itself - the signature, the audience, the recipient, the
 * validity window, the request it answers and the assertion that must never be
 * accepted twice - is the official better-auth SSO plugin's, which does it with
 * samlify. Nothing here parses or verifies XML. What Polaris adds is policy:
 *
 * - Providers are configured only by a platform administrator, through
 *   Polaris's own action. The plugin's endpoints for registering, editing and
 *   verifying providers are closed, so no signed-in user can add an identity
 *   provider that would then vouch for somebody else's address.
 * - A first sign-in creates an account only when that provider allows it, and
 *   only for an address in one of that provider's own domains.
 * - Where a provider is enforced, every other way in for its domains is refused,
 *   except for a platform administrator, whose password is the way back in when
 *   the provider is broken.
 * - The address a sign-in returns to is a path on this deployment, never a URL.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { sso } from "@better-auth/sso";
import { Extractor } from "samlify";
import { SSO_GROUPS_FIELD } from "./saml-config.js";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

/** The sign-in that starts at the identity provider's door. */
export const SSO_SIGN_IN_PATH = "/sign-in/sso";

/** The code a refused password sign-in answers with, so the screen can offer SSO. */
export const SSO_REQUIRED_CODE = "SSO_REQUIRED";

/** Where a refused SAML response lands: the sign-in screen, with a generic notice. */
export const SSO_ERROR_PATH = "/oauth/login?error=sso";

/** The plugin's key for a sign-in request it issued, the one a response must answer. */
const AUTHN_REQUEST_PREFIX = "saml-authn-request:";

/** The two routes a SAML response is posted to. */
export const ASSERTION_PATHS: ReadonlySet<string> = new Set([
    "/sso/saml2/sp/acs/:providerId",
    "/sso/saml2/callback/:providerId"
]);

/** How far apart the two clocks may be before an assertion is out of its window. */
const CLOCK_SKEW_MS = 3 * 60 * 1000;

/**
 * The plugin endpoints Polaris does not expose: provider management is the
 * admin action's, and an endpoint that let any signed-in account register an
 * identity provider is an endpoint that lets it mint other people's sign-ins.
 */
export const CLOSED_SSO_PATHS: ReadonlySet<string> = new Set([
    "/sso/register",
    "/sso/update-provider",
    "/sso/delete-provider",
    "/sso/providers",
    "/sso/get-provider",
    "/sso/request-domain-verification",
    "/sso/verify-domain"
]);

/** The password and emailed-link sign-ins an enforced domain may not use. */
const PASSWORD_PATHS: ReadonlySet<string> = new Set(["/sign-in/email", "/sign-in/magic-link"]);

/** The return addresses `/sign-in/sso` accepts, each of which must be a path here. */
const RETURN_FIELDS = ["callbackURL", "errorCallbackURL", "newUserCallbackURL"] as const;

/** Every provider's sign-in policy, as the domain rules read it. */
export async function samlDomainPolicies(): Promise<
    (core.SamlDomainPolicy & { allowSignUp: boolean })[]
> {
    const rows = await prisma.ssoProvider.findMany({
        select: {
            providerId: true,
            domain: true,
            enforced: true,
            domainVerified: true,
            allowSignUp: true
        }
    });
    return rows.map((row) => ({
        providerId: row.providerId,
        domains: core.parseSamlDomains(row.domain),
        enforced: row.enforced,
        domainVerified: row.domainVerified,
        allowSignUp: row.allowSignUp
    }));
}

/**
 * Refuses a password sign-in for an address whose domain must use its identity
 * provider. Answers before the password is checked, from the domain alone where
 * it can, so an address with no account is refused the same way as one with.
 */
async function refusePasswordForEnforcedDomain(email: string): Promise<void> {
    const providers = await samlDomainPolicies();
    if (!core.passwordSignInRefused({ email, isAdmin: false }, providers)) return;
    const user = await prisma.user.findUnique({
        where: { email: email.trim().toLowerCase() },
        select: { isAdmin: true }
    });
    if (core.passwordSignInRefused({ email, isAdmin: user?.isAdmin ?? false }, providers)) {
        throw new APIError("FORBIDDEN", {
            code: SSO_REQUIRED_CODE,
            message: "This account signs in with single sign-on."
        });
    }
}

/**
 * Refuses a session for an account whose domain must use its identity provider,
 * when it comes through a way in that never asks that provider - a passkey, a
 * scanned code, an emailed link, a connected account. Without this, someone
 * offboarded at the provider keeps every other door. A platform administrator
 * passes, as with a password.
 */
export async function refuseSessionForEnforcedDomain(userId: string): Promise<void> {
    const providers = await samlDomainPolicies();
    if (!providers.some((provider) => provider.enforced && provider.domainVerified)) return;
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, isAdmin: true }
    });
    if (user && core.passwordSignInRefused(user, providers)) {
        throw new APIError("FORBIDDEN", {
            code: SSO_REQUIRED_CODE,
            message: "This account signs in with single sign-on."
        });
    }
}

/**
 * Whether the sign-in in progress may create this account: only a sign-in that
 * came through a provider that allows it, for an address in that provider's own
 * domains. Any other path is not this rule's to judge and passes untouched.
 */
export async function samlSignUpAllowed(
    email: string,
    context: { path?: string; params?: Record<string, string | undefined> } | null
): Promise<boolean> {
    if (!context?.path?.startsWith("/sso/")) return true;
    const providerId = context.params?.providerId;
    if (!providerId) return false;
    const provider = (await samlDomainPolicies()).find((entry) => entry.providerId === providerId);
    if (!provider?.allowSignUp) return false;
    return core.providerForEmail(email, [provider]) !== null;
}

/**
 * The request id a SAML response says it answers, read with the same library
 * the plugin parses the response with, so the two can never disagree about it.
 */
export function samlResponseRequestId(encoded: string): string | null {
    try {
        const xml = Buffer.from(encoded.replace(/\s+/g, ""), "base64").toString("utf8");
        const { response } = Extractor.extract(xml, [
            { key: "response", localPath: ["Response"], attributes: ["ID", "InResponseTo"] }
        ]) as { response?: { inResponseTo?: unknown } | null };
        const id = response?.inResponseTo;
        return typeof id === "string" && id.length > 0 && id.length <= 256 ? id : null;
    } catch {
        return null;
    }
}

/**
 * Refuses a SAML response that does not answer a sign-in started here, for this
 * provider, before the response is looked at.
 *
 * The request is only read here, not spent: the plugin spends it right after
 * (atomically, so the same response can never be posted twice) and needs the
 * record it stored to finish the sign-in. The plugin runs with IdP-initiated
 * sign-in allowed, so this is what refuses an unsolicited response. The test
 * suite signs in end to end, so a plugin upgrade that changes this fails there
 * rather than in production.
 */
async function requireAnsweredRequest(ctx: {
    body?: unknown;
    params?: Record<string, string>;
    context: {
        baseURL: string;
        logger: { warn: (message: string, ...args: unknown[]) => void };
        internalAdapter: {
            findVerificationValue: (identifier: string) => Promise<{ value: string } | null>;
        };
    };
    redirect: (url: string) => unknown;
}): Promise<void> {
    const refuse = (reason: string): never => {
        ctx.context.logger.warn(`SAML response refused: ${reason}`, {
            providerId: ctx.params?.providerId
        });
        throw ctx.redirect(`${new URL(ctx.context.baseURL).origin}${SSO_ERROR_PATH}`);
    };
    const encoded = (ctx.body as { SAMLResponse?: unknown } | undefined)?.SAMLResponse;
    if (typeof encoded !== "string") return refuse("no response");
    const requestId = samlResponseRequestId(encoded);
    if (!requestId) return refuse("it answers no sign-in request");
    const stored = await ctx.context.internalAdapter.findVerificationValue(
        `${AUTHN_REQUEST_PREFIX}${requestId}`
    );
    let providerId: unknown = null;
    try {
        providerId = stored
            ? (JSON.parse(stored.value) as { providerId?: unknown }).providerId
            : null;
    } catch {
        providerId = null;
    }
    if (!stored) return refuse("unknown, expired or already answered request");
    if (providerId !== ctx.params?.providerId) return refuse("request was for another provider");
}

/** Told who signed in through a provider, and the groups it says they are in. */
export type SsoSignedIn = (input: {
    userId: string;
    providerId: string;
    groups: readonly string[];
}) => Promise<void>;

/** The groups an assertion carried: an attribute with one value is one string. */
export function assertedGroups(value: unknown): string[] {
    const list = Array.isArray(value) ? value : [value];
    return [
        ...new Set(
            list
                .filter((entry): entry is string => typeof entry === "string")
                .map((entry) => entry.trim())
                .filter((entry) => entry.length > 0 && entry.length <= 256)
        )
    ].slice(0, 2000);
}

/** The SSO plugin with Polaris's rules around it. */
export function samlSsoPlugin(onSignedIn?: SsoSignedIn): BetterAuthPlugin {
    const plugin = sso({
        // Every sign-in and not only the first: somebody taken out of a group at
        // the provider loses here what the group gave them.
        provisionUserOnEveryLogin: true,
        ...(onSignedIn
            ? {
                  provisionUser: async ({ user, userInfo, provider }) =>
                      onSignedIn({
                          userId: user.id,
                          providerId: provider.providerId,
                          groups: assertedGroups(userInfo[SSO_GROUPS_FIELD])
                      })
              }
            : {}),
        // Polaris's action proves the domains (a DNS record) before it marks a
        // provider verified; the plugin refuses an unverified provider and links
        // an existing account only when the address is in a verified domain.
        domainVerification: { enabled: true },
        // Account creation is decided per provider by `samlSignUpAllowed`.
        disableImplicitSignUp: false,
        providersLimit: 0,
        saml: {
            // The plugin records each sign-in request it issues and spends it when
            // the response arrives; `requireAnsweredRequest` checks it first and
            // also refuses every unsolicited (IdP-initiated) response.
            enableInResponseToValidation: true,
            allowIdpInitiated: true,
            requireTimestamps: true,
            clockSkew: CLOCK_SKEW_MS,
            algorithms: { onDeprecated: "reject" }
        }
    }) as unknown as BetterAuthPlugin;

    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            before: [
                {
                    matcher: (context) => CLOSED_SSO_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async () => {
                        throw new APIError("NOT_FOUND");
                    })
                },
                {
                    matcher: (context) => context.path === SSO_SIGN_IN_PATH,
                    handler: createAuthMiddleware(async (ctx) => {
                        const body = (ctx.body ?? {}) as Record<string, unknown>;
                        for (const field of RETURN_FIELDS) {
                            const value = body[field];
                            if (value === undefined) continue;
                            if (typeof value !== "string" || core.sameOriginPath(value) === null) {
                                throw new APIError("BAD_REQUEST", {
                                    message: "Invalid return address."
                                });
                            }
                        }
                    })
                },
                {
                    matcher: (context) => ASSERTION_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async (ctx) => {
                        await requireAnsweredRequest(ctx as never);
                    })
                },
                {
                    matcher: (context) => PASSWORD_PATHS.has(context.path ?? ""),
                    handler: createAuthMiddleware(async (ctx) => {
                        const email = (ctx.body as { email?: unknown } | undefined)?.email;
                        if (typeof email === "string") await refusePasswordForEnforcedDomain(email);
                    })
                },
                ...(plugin.hooks?.before ?? [])
            ]
        }
    };
}

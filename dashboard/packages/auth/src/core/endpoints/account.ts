/**
 * The accounts a user holds: listing them, unlinking one, and the doors that
 * only matter with a connected identity provider.
 *
 * Polaris configures no such provider here (connected accounts are its own
 * screens), so linking one, signing in with one, and reading or refreshing a
 * provider's tokens answer exactly as an instance without providers answers.
 * Accounts are listed without any secret column: no password, no token.
 */

import { AuthError } from "../errors.js";
import { object, optional, rules } from "../schema.js";
import { defineEndpoint, type Endpoint, type Schema } from "../endpoint.js";
import { requireSession, sessionOf, type AccountEndpointContext } from "./kit.js";

/** The fields of an account row an answer carries, in the order it carries them. */
const ACCOUNT_OUTPUT = ["accountId", "providerId", "userId", "createdAt", "updatedAt", "id"] as const;

function splitScopes(scope: unknown): string[] {
    if (typeof scope !== "string" || !scope) return [];
    return scope
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
}

export const listAccounts: Endpoint = defineEndpoint(
    "/list-accounts",
    { method: "GET", use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        const accounts = await ctx.context.store.findAccounts(ctx.context.session!.user.id);
        return accounts.map((account) => ({
            ...Object.fromEntries(ACCOUNT_OUTPUT.map((key) => [key, account[key]])),
            scopes: splitScopes(account.scope)
        }));
    }
);

export const unlinkAccount: Endpoint = defineEndpoint(
    "/unlink-account",
    { method: "POST", body: object({ accountId: rules.string() }), use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ accountId: string }>;
        const { store, session } = ctx.context;
        const accounts = await store.findAccounts(session!.user.id);
        if (accounts.length === 1)
            throw AuthError.of("BAD_REQUEST", {
                code: "FAILED_TO_UNLINK_LAST_ACCOUNT",
                message: "You can't unlink your last account"
            });
        const held = accounts.find((account) => account.id === ctx.body.accountId);
        if (!held) throw AuthError.of("BAD_REQUEST", ACCOUNT_NOT_FOUND);
        await store.deleteAccount(String(held.id));
        return { status: true };
    }
);

const ACCOUNT_NOT_FOUND = { code: "ACCOUNT_NOT_FOUND", message: "Account not found" };

/**
 * Exactly one of `{ accountId }` or `{ useAccountCookie: true }`, either
 * with an optional `userId`, and nothing else. A request that fits neither
 * is "Invalid input", unless exactly one reading fails only on keys it does
 * not know, in which case those keys are named.
 */
export const accountSelection: Schema = {
    "~standard": {
        validate(value: unknown) {
            const fail = (message = "Invalid input") => ({ issues: [{ message }] });
            if (typeof value !== "object" || value === null || Array.isArray(value)) return fail();
            const input = value as Record<string, unknown>;
            const userOk = input.userId === undefined || typeof input.userId === "string";
            const readings = [
                { key: "accountId", valid: typeof input.accountId === "string" },
                { key: "useAccountCookie", valid: input.useAccountCookie === true }
            ].map(({ key, valid }) => {
                const allowed = [key, "userId"];
                return {
                    unknown: Object.keys(input).filter((name) => !allowed.includes(name)),
                    typed: valid && userOk
                };
            });
            const exact = readings.find((reading) => reading.typed && reading.unknown.length === 0);
            if (exact) return { value: { ...input } };
            const onlyUnknown = readings.filter((reading) => reading.typed && reading.unknown.length);
            if (onlyUnknown.length !== 1) return fail();
            const names = (onlyUnknown[0] as { unknown: string[] }).unknown.map((n) => `"${n}"`);
            return fail(`Unrecognized key${names.length > 1 ? "s" : ""}: ${names.join(", ")}`);
        }
    }
};

/**
 * The selected account among the caller's own. An HTTP caller must have a
 * session, and its user wins over any `userId` named in the request. A
 * cookie-held account is never stored here, so only an id can select one.
 */
async function selectedAccount(
    ctx: AccountEndpointContext,
    selection: { accountId?: string }
): Promise<Record<string, unknown>> {
    const session = await sessionOf(ctx);
    if (!session) throw new AuthError("UNAUTHORIZED");
    if (selection.accountId !== undefined) {
        const accounts = await ctx.context.store.findAccounts(session.user.id);
        const held = accounts.find((account) => account.id === selection.accountId);
        if (held) return held;
    }
    throw AuthError.of("BAD_REQUEST", ACCOUNT_NOT_FOUND);
}

function noProvider(account: Record<string, unknown>): AuthError {
    return new AuthError("BAD_REQUEST", {
        message: `Provider ${String(account.providerId)} is not supported.`,
        code: "PROVIDER_NOT_SUPPORTED"
    });
}

export const getAccessToken: Endpoint = defineEndpoint(
    "/get-access-token",
    { method: "POST", body: accountSelection },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ accountId?: string }>;
        throw noProvider(await selectedAccount(ctx, ctx.body));
    }
);

export const refreshToken: Endpoint = defineEndpoint(
    "/refresh-token",
    { method: "POST", body: accountSelection },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ accountId?: string }>;
        throw noProvider(await selectedAccount(ctx, ctx.body));
    }
);

export const accountInfo: Endpoint = defineEndpoint(
    "/account-info",
    { method: "GET", query: accountSelection },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<unknown, { accountId?: string }>;
        await selectedAccount(ctx, ctx.query);
        throw new AuthError("BAD_REQUEST", {
            message: "Account is not associated with a configured social provider.",
            code: "PROVIDER_NOT_CONFIGURED"
        });
    }
);

/** Signing in with, or linking, an identity provider no instance here has set up. */
function providerNotFound(ctx: AccountEndpointContext): AuthError {
    ctx.context.logger.error(
        "Provider not found. Make sure to add the provider in your auth config"
    );
    return AuthError.of("NOT_FOUND", { code: "PROVIDER_NOT_FOUND", message: "Provider not found" });
}

const socialBody = {
    callbackURL: optional(rules.string()),
    newUserCallbackURL: optional(rules.string()),
    errorCallbackURL: optional(rules.string()),
    provider: rules.string({ message: "Invalid input" }),
    disableRedirect: optional(rules.boolean()),
    idToken: optional(rules.any()),
    scopes: optional(rules.any()),
    requestSignUp: optional(rules.boolean()),
    loginHint: optional(rules.string()),
    additionalParams: optional(rules.any()),
    additionalData: optional(rules.any())
};

export const signInSocial: Endpoint = defineEndpoint(
    "/sign-in/social",
    { method: "POST", body: object(socialBody) },
    async (raw) => {
        throw providerNotFound(raw as AccountEndpointContext);
    }
);

export const linkSocial: Endpoint = defineEndpoint(
    "/link-social",
    { method: "POST", body: object(socialBody), use: [requireSession] },
    async (raw) => {
        throw providerNotFound(raw as AccountEndpointContext);
    }
);

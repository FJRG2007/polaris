/**
 * Sign-in by emailed link: `/sign-in/magic-link` and `/magic-link/verify`, with
 * the link bound to the browser and connection that asked for it
 * (`email-link.ts`). The link is spent once; sign-up is closed.
 */

import { AuthError } from "../errors.js";
import { checkCallbacks } from "../origin.js";
import { formOriginCheck } from "./sign-in.js";
import type { EndpointPlugin } from "./plugin.js";
import { LOWER, UPPER, randomString } from "../random.js";
import { object, optional, rules, type Rule } from "../schema.js";
import { defineEndpoint, type Endpoint, type Middleware } from "../endpoint.js";
import {
    ACCOUNT_ERRORS,
    setSessionCookie,
    userOutput,
    type AccountEndpointContext
} from "./kit.js";
import {
    EMAIL_LINK_ELSEWHERE_PATH,
    EMAIL_LINK_TTL_SECONDS,
    MAGIC_LINK_VERIFY_PATH,
    bindRequester,
    emailLinkMessage,
    linkOnRequestHost,
    requesterVerdict,
    type EmailLinkOptions
} from "../../email-link.js";

const SIGN_IN_PATH = "/sign-in/magic-link";

const LOCK_EXPIRES_MS = 5000;
const LOCK_WAIT_MS = 2000;
const LOCK_POLL_MS = 250;

const identifierOf = (token: string) => `magic-link:${token}`;

/** What the binding helpers ask of a context, over this one. */
function linkContext(ctx: AccountEndpointContext): Parameters<typeof bindRequester>[0] {
    const { store, createAuthCookie } = ctx.context;
    return {
        headers: ctx.headers,
        request: ctx.request,
        getCookie: (name) => ctx.getCookie(name),
        setCookie: (name, value, attributes) => ctx.setCookie(name, value, attributes),
        context: {
            isTrustedOrigin: (url) => ctx.context.isTrustedOrigin(url),
            createAuthCookie: (name, attributes) => createAuthCookie(name, attributes) as never,
            internalAdapter: {
                createVerificationValue: (data) => store.createVerificationValue(data, ctx),
                findVerificationValue: async (identifier) =>
                    (await store.findVerificationValue(identifier)) as {
                        value: string;
                        expiresAt: Date;
                    } | null,
                deleteVerificationByIdentifier: (identifier) =>
                    store.deleteVerificationByIdentifier(identifier)
            }
        }
    };
}

interface LinkRecord {
    email: string;
    name?: string;
}

const RECORD_KEYS: ReadonlySet<string> = new Set(["type", "email", "name"]);

function readRecord(value: unknown): LinkRecord | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(String(value));
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).some((key) => !RECORD_KEYS.has(key))) return null;
    if (record.type !== "magic-link" || "issues" in rules.email().check(record.email)) return null;
    if (record.name !== undefined && typeof record.name !== "string") return null;
    return record as unknown as LinkRecord;
}

/**
 * An address nobody had proven is proven by the link: every account link and
 * session made before that is removed, so the owner of the mailbox inherits
 * none of them. One caller does it at a time.
 */
async function claimUnprovenAccount(ctx: AccountEndpointContext, userId: string) {
    const { store } = ctx.context;
    const lock = `revoke-unproven-account-access:${userId}`;
    const taken = await store.reserveVerificationValue({
        identifier: lock,
        value: userId,
        expiresAt: new Date(Date.now() + LOCK_EXPIRES_MS)
    });
    if (!taken) {
        const deadline = Date.now() + LOCK_WAIT_MS;
        while (Date.now() < deadline) {
            const held = await store.findVerificationValue(lock);
            if (!held) break;
            if ((held.expiresAt as Date) <= new Date()) {
                await store.deleteVerificationByIdentifier(lock);
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
        }
        return store.findUserById(userId);
    }
    try {
        const user = await store.findUserById(userId);
        if (!user || user.emailVerified) return user;
        for (const account of await store.findAccounts(userId))
            await store.deleteAccount(String(account.id));
        await store.deleteUserSessions(userId);
        return await store.updateUser(userId, { emailVerified: true });
    } finally {
        await store.deleteVerificationByIdentifier(lock).catch(() => {});
    }
}

interface SignInBody {
    email: string;
    name?: string;
    callbackURL?: string;
    newUserCallbackURL?: string;
    errorCallbackURL?: string;
}

const metadata: Rule = {
    check: (value) =>
        typeof value === "object" && value !== null && !Array.isArray(value)
            ? { value }
            : { issues: [{ message: `Invalid input: expected record, received ${typeof value}` }] }
};

function signInMagicLink(options: EmailLinkOptions, log: (error: string) => void): Endpoint {
    return defineEndpoint(
        SIGN_IN_PATH,
        {
            method: "POST",
            body: object({
                email: rules.email(),
                name: optional(rules.string()),
                callbackURL: optional(rules.string()),
                newUserCallbackURL: optional(rules.string()),
                errorCallbackURL: optional(rules.string()),
                metadata: optional(metadata)
            }),
            use: [formOriginCheck]
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<SignInBody>;
            const { email, name, callbackURL, newUserCallbackURL, errorCallbackURL } = ctx.body;
            const token = randomString(32, `${LOWER}${UPPER}`);
            const stored = await ctx.context.store.createVerificationValue(
                {
                    identifier: identifierOf(token),
                    value: JSON.stringify({ type: "magic-link", email, name }),
                    expiresAt: new Date(Date.now() + EMAIL_LINK_TTL_SECONDS * 1000)
                },
                ctx
            );
            if (!stored)
                throw AuthError.of(
                    "INTERNAL_SERVER_ERROR",
                    ACCOUNT_ERRORS.FAILED_TO_CREATE_VERIFICATION
                );
            const base = new URL(ctx.context.baseURL);
            const path = base.pathname === "/" ? "" : base.pathname;
            const url = new URL(`${path}${MAGIC_LINK_VERIFY_PATH}`, base.origin);
            url.searchParams.set("token", token);
            url.searchParams.set("callbackURL", callbackURL || "/");
            if (newUserCallbackURL)
                url.searchParams.set("newUserCallbackURL", newUserCallbackURL);
            if (errorCallbackURL) url.searchParams.set("errorCallbackURL", errorCallbackURL);
            const link = linkContext(ctx);
            // Marked for every address alike, before the account's own choice,
            // so the answer never says whether the address has an account.
            await bindRequester(link, token);
            if (await options.allowed(email)) {
                const result = await options.send({
                    to: email,
                    ...emailLinkMessage(linkOnRequestHost(link, url.toString()))
                });
                if (result.error) log(result.error);
            }
            return { status: true };
        }
    );
}

interface VerifyQuery {
    token: string;
    callbackURL?: string;
    errorCallbackURL?: string;
    newUserCallbackURL?: string;
}

function redirectTarget(key: keyof VerifyQuery): Middleware {
    return (raw) => {
        const ctx = raw as AccountEndpointContext<unknown, VerifyQuery>;
        checkCallbacks(
            {
                request: ctx.request,
                trustedOrigins: ctx.context.trustedOrigins,
                skip: ctx.context.skipOriginCheck === true
            },
            ctx.query[key] || "/"
        );
    };
}

const magicLinkVerify: Endpoint = defineEndpoint(
    MAGIC_LINK_VERIFY_PATH,
    {
        method: "GET",
        query: object({
            token: rules.string(),
            callbackURL: optional(rules.string()),
            errorCallbackURL: optional(rules.string()),
            newUserCallbackURL: optional(rules.string())
        }),
        use: [
            redirectTarget("callbackURL"),
            redirectTarget("newUserCallbackURL"),
            redirectTarget("errorCallbackURL")
        ]
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<unknown, VerifyQuery>;
        const { store, baseURL } = ctx.context;
        const callbackURL = new URL(ctx.query.callbackURL || "/", baseURL).toString();
        const errorURL = new URL(ctx.query.errorCallbackURL || callbackURL, baseURL);
        const refused = (error: string): AuthError => {
            errorURL.searchParams.set("error", error);
            // The three targets were checked against the trusted origins by `use`.
            return ctx.redirect(errorURL.toString()); // enigma:allow-open-redirect
        };
        const identifier = identifierOf(ctx.query.token);
        const pending = await store.findVerificationValue(identifier);
        if (!pending || !readRecord(pending.value)) throw refused("INVALID_TOKEN");
        const spent = await store.consumeVerificationValue(identifier);
        const record = spent ? readRecord(spent.value) : null;
        if (!record) throw refused("INVALID_TOKEN");
        let user = (await store.findUserByEmail(record.email))?.user ?? null;
        if (!user) throw refused("new_user_signup_disabled");
        if (!user.emailVerified) {
            user = await claimUnprovenAccount(ctx, user.id);
            if (!user) throw refused("user_not_found");
        }
        const session = await store.createSession(user.id, {
            headers: ctx.headers,
            context: ctx
        });
        if (!session) throw refused("failed_to_create_session");
        await setSessionCookie(ctx, { session, user });
        if (!ctx.query.callbackURL)
            return { token: session.token, user: userOutput(user), session };
        throw ctx.redirect(callbackURL);
    }
);

export function emailedLinkEndpoints(
    options: EmailLinkOptions & { readonly log?: (error: string) => void }
): EndpointPlugin {
    const log = options.log ?? ((error: string) => console.error("magic link not sent:", error));
    return {
        endpoints: [signInMagicLink(options, log), magicLinkVerify],
        before: [
            {
                matcher: (ctx) => ctx.path === MAGIC_LINK_VERIFY_PATH,
                // Before the endpoint, so a link opened somewhere else is never spent.
                handler: async (raw) => {
                    const ctx = raw as AccountEndpointContext;
                    const token = (ctx.query as { token?: unknown } | undefined)?.token;
                    const verdict = await requesterVerdict(
                        linkContext(ctx),
                        typeof token === "string" ? token : ""
                    );
                    if (verdict === "elsewhere") throw ctx.redirect(EMAIL_LINK_ELSEWHERE_PATH);
                }
            }
        ]
    };
}

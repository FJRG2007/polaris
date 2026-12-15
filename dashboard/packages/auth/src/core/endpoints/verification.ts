/**
 * Email verification, the health check and the error page.
 *
 * Polaris sends no verification mail through these endpoints, and nothing
 * mints a verification token, so asking for a mail is refused and any token
 * presented is one this instance never issued.
 */

import { AuthError } from "../errors.js";
import { callbackCheck } from "./password.js";
import { object, optional, rules } from "../schema.js";
import { defineEndpoint, type Endpoint } from "../endpoint.js";
import { ACCOUNT_ERRORS, appendQueryParams, type AccountEndpointContext } from "./kit.js";

export const sendVerificationEmail: Endpoint = defineEndpoint(
    "/send-verification-email",
    {
        method: "POST",
        body: object({ email: rules.email(), callbackURL: optional(rules.string()) })
    },
    async (raw) => {
        (raw as AccountEndpointContext).context.logger.error("Verification email isn't enabled.");
        throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.VERIFICATION_EMAIL_NOT_ENABLED);
    }
);

export const verifyEmail: Endpoint = defineEndpoint(
    "/verify-email",
    {
        method: "GET",
        query: object({ token: rules.string(), callbackURL: optional(rules.string()) }),
        use: [callbackCheck((ctx) => (ctx.query as { callbackURL?: string }).callbackURL)]
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<unknown, { token: string; callbackURL?: string }>;
        const { callbackURL } = ctx.query;
        if (callbackURL)
            throw ctx.redirect(
                appendQueryParams(callbackURL, new URLSearchParams({ error: "INVALID_TOKEN" }))
            );
        throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.INVALID_TOKEN);
    }
);

export const ok: Endpoint = defineEndpoint("/ok", { method: "GET" }, async () => ({ ok: true }));

function escapeHtml(input: string): string {
    return input
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Where a browser lands after a failure it cannot show in place: sent to the
 * home page with the code (and the provider's description) in the query. Only
 * a plain code is carried; anything else reads as an unknown error.
 */
export const errorPage: Endpoint = defineEndpoint(
    "/error",
    { method: "GET" },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        const url = new URL(ctx.request?.url ?? ctx.context.baseURL);
        const given = url.searchParams.get("error") || "UNKNOWN";
        const code = /^['A-Za-z0-9_-]+$/.test(given) ? given : "UNKNOWN";
        const description = url.searchParams.get("error_description") || null;
        const params = new URLSearchParams({ error: code });
        if (description) params.set("error_description", description);
        if (process.env.NODE_ENV === "production") {
            return new Response(null, { status: 302, headers: { Location: `/?${params}` } });
        }
        return new Response(
            `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Error</title></head><body><h1>Something went wrong</h1><p>${escapeHtml(code)}</p>${description ? `<p>${escapeHtml(description)}</p>` : ""}</body></html>`,
            { headers: { "Content-Type": "text/html" } }
        );
    }
);

const CALLBACK_FIELDS = [
    "code",
    "error",
    "device_id",
    "error_description",
    "state",
    "user",
    "iss"
] as const;

const callbackShape = object(
    Object.fromEntries(CALLBACK_FIELDS.map((field) => [field, optional(rules.string())])),
    { optional: true }
);

/**
 * The identity provider's return trip. No provider is set up here and no
 * state is ever issued, so every request is sent to the error page. A form
 * post is first turned into the same request as a link.
 */
export const oauthCallback: Endpoint = defineEndpoint(
    "/callback/:id",
    {
        method: ["GET", "POST"],
        body: callbackShape,
        query: callbackShape,
        metadata: {
            allowedMediaTypes: ["application/x-www-form-urlencoded", "application/json"]
        }
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<
            Record<string, string> | undefined,
            Record<string, string> | undefined
        >;
        const errorURL = `${ctx.context.baseURL}/error`;
        if (ctx.method === "POST") {
            const merged = { ...ctx.body, ...ctx.query };
            const params = new URLSearchParams();
            for (const field of CALLBACK_FIELDS)
                if (merged[field] !== undefined) params.set(field, String(merged[field]));
            throw ctx.redirect(`${ctx.context.baseURL}/callback/${ctx.params.id}?${params}`);
        }
        const state = ctx.query?.state;
        // A state is only ever one this instance stored; none is ever stored here.
        if (state) await ctx.context.store.findVerificationValue(state);
        const code = state ? "state_mismatch" : "state_not_found";
        ctx.context.logger.error(code);
        throw ctx.redirect(appendQueryParams(errorURL, new URLSearchParams({ error: code })));
    }
);

/**
 * The signed-in account itself: its name and picture, and the doors Polaris
 * keeps shut here (deleting the account and changing its address, which go
 * through Polaris's own screens instead).
 *
 * - Only `name` and `image` can be changed. The address never; a server-only
 *   field (`isAdmin`, `username`, `twoFactorEnabled`) is refused when given a
 *   value, and anything else is ignored.
 */

import { AuthError } from "../errors.js";
import { callbackCheck } from "./password.js";
import { object, optional, record, rules } from "../schema.js";
import { defineEndpoint, type Endpoint } from "../endpoint.js";
import {
    ACCOUNT_ERRORS,
    requireSession,
    requireStoredSession,
    setSessionCookie,
    type AccountEndpointContext
} from "./kit.js";

/** User fields only the server writes, in the order they are checked. */
const SERVER_ONLY_FIELDS = ["isAdmin", "username", "twoFactorEnabled"] as const;

export const updateUser: Endpoint = defineEndpoint(
    "/update-user",
    { method: "POST", body: record(), use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<Record<string, unknown>>;
        const body = ctx.body;
        if (typeof body !== "object" || Array.isArray(body))
            throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.BODY_MUST_BE_AN_OBJECT);
        if (body.email) throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.EMAIL_CAN_NOT_BE_UPDATED);
        const { name, image, ...rest } = body;
        for (const field of SERVER_ONLY_FIELDS) {
            if (field in rest && rest[field]) {
                throw new AuthError("BAD_REQUEST", {
                    message: `${field} is not allowed to be set`,
                    code: ACCOUNT_ERRORS.FIELD_NOT_ALLOWED.code
                });
            }
        }
        if (image === undefined && name === undefined)
            throw new AuthError("BAD_REQUEST", { message: "No fields to update" });
        const session = ctx.context.session!;
        const updated = (await ctx.context.store.updateUser(session.user.id, { name, image })) ?? {
            ...session.user,
            ...(name !== undefined && { name }),
            ...(image !== undefined && { image })
        };
        await setSessionCookie(ctx, { session: session.session, user: updated });
        return { status: true };
    }
);

export const deleteUser: Endpoint = defineEndpoint(
    "/delete-user",
    {
        method: "POST",
        body: object({
            callbackURL: optional(rules.string()),
            password: optional(rules.string()),
            token: optional(rules.string())
        }),
        use: [requireStoredSession]
    },
    async (raw) => {
        (raw as AccountEndpointContext).context.logger.error(
            "Delete user is disabled. Enable it in the options"
        );
        throw new AuthError("NOT_FOUND");
    }
);

export const deleteUserCallback: Endpoint = defineEndpoint(
    "/delete-user/callback",
    {
        method: "GET",
        query: object({ token: rules.string(), callbackURL: optional(rules.string()) }),
        use: [callbackCheck((ctx) => (ctx.query as { callbackURL?: string }).callbackURL)]
    },
    async (raw) => {
        (raw as AccountEndpointContext).context.logger.error(
            "Delete user is disabled. Enable it in the options"
        );
        throw new AuthError("NOT_FOUND", { message: "Not found", code: "NOT_FOUND" });
    }
);

export const changeEmail: Endpoint = defineEndpoint(
    "/change-email",
    {
        method: "POST",
        body: object({ newEmail: rules.email(), callbackURL: optional(rules.string()) }),
        use: [requireStoredSession]
    },
    async (raw) => {
        (raw as AccountEndpointContext).context.logger.error("Change email is disabled.");
        throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.CHANGE_EMAIL_DISABLED);
    }
);

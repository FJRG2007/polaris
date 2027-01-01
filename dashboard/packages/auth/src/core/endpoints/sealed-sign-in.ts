/**
 * The sign-ins whose proof happens in the app: a connected outside account and
 * a password proved over OPAQUE. Each issues a session the way a password
 * sign-in does, so the hooks keyed by path (second factor, sign-in record,
 * session-create rules) apply to it. Both are sealed from HTTP, twice.
 */

import { z } from "zod";
import { AuthError } from "../errors.js";
import { OPAQUE_SIGN_IN_PATH } from "../../opaque-sign-in.js";
import { defineEndpoint, type Endpoint } from "../endpoint.js";
import { CONNECTION_SIGN_IN_PATH } from "../../connection-sign-in.js";
import { setSessionCookie, type AccountEndpointContext } from "./kit.js";
import { notFound, sealedFromHttp, type EndpointPlugin } from "./plugin.js";

async function issue(ctx: AccountEndpointContext, userId: string): Promise<string> {
    if (ctx.request) throw notFound();
    const { store } = ctx.context;
    const user = await store.findUserById(userId);
    if (!user) throw new AuthError("UNAUTHORIZED", { message: "That account is no longer here." });
    const session = await store.createSession(user.id, { headers: ctx.headers, context: ctx });
    if (!session)
        throw new AuthError("INTERNAL_SERVER_ERROR", { message: "Session not created" });
    ctx.context.setNewSession({ session, user });
    // Here rather than in a hook, in a password sign-in's order: the cookie
    // exists, and the second-factor gate takes it back when a challenge is due.
    await setSessionCookie(ctx, { session, user });
    return session.id;
}

const connectionSignIn: Endpoint = defineEndpoint(
    CONNECTION_SIGN_IN_PATH,
    {
        method: "POST",
        body: z.object({
            userId: z.string(),
            provider: z.string(),
            challenge: z.boolean(),
            identityProviderProven: z.boolean().optional()
        })
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ userId: string }>;
        const sessionId = await issue(ctx, ctx.body.userId);
        return { signedIn: true, sessionId };
    }
);

const opaqueSignIn: Endpoint = defineEndpoint(
    OPAQUE_SIGN_IN_PATH,
    { method: "POST", body: z.object({ userId: z.string() }) },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ userId: string }>;
        await issue(ctx, ctx.body.userId);
        return { signedIn: true };
    }
);

export function sealedSignInEndpoints(): EndpointPlugin {
    return {
        endpoints: [connectionSignIn, opaqueSignIn],
        before: [sealedFromHttp(new Set([CONNECTION_SIGN_IN_PATH, OPAQUE_SIGN_IN_PATH]))]
    };
}

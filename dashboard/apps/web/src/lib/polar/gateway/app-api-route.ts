/**
 * The HTTP side of `app-api.ts`: a key with `polar.apps`, throttled like the
 * other session routes, refusals in the API's own shape.
 */

import { readBody } from "@/lib/deploy/api/http";
import { AppApiRefusal, mayManageApps } from "@/lib/polar/gateway/app-api";
import { SessionApiRefusal, sessionApiRoute } from "@/lib/agents/session-api-http";

type Context = Parameters<Parameters<typeof sessionApiRoute>[2]>[0];

export const readAppBody = (request: Request) => readBody(request);

export function appApiRoute(changes: boolean, handler: (context: Context) => Promise<Response>) {
    return sessionApiRoute("polar.apps", changes, async (context) => {
        try {
            await mayManageApps(context.principal.userId, context.principal.keyId);
            return await handler(context);
        } catch (error) {
            if (error instanceof AppApiRefusal)
                throw new SessionApiRefusal(error.status, error.message);
            throw error;
        }
    });
}

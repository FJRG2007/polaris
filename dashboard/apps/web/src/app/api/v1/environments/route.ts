/**
 * GET  /api/v1/environments - the Code environments this key's owner may use:
 *      their own and the organization's. Secrets by name only, never a value.
 * POST /api/v1/environments - create one. An organization one needs the
 *      agents.environments scope on the key.
 */

import { readBody } from "@/lib/deploy/api/http";
import * as store from "@/lib/agents/environments/store";
import { actorForScopes, mayWrite, publicEnvironment, refusalAnswer } from "@/lib/agents/environments/service";
import { SessionApiRefusal, answer, sessionApiRoute } from "@/lib/agents/session-api-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = sessionApiRoute("agents.read", false, async ({ principal }) => {
    const views = await store.listEnvironments(actorForScopes(principal.userId, principal.scopes));
    return answer({ environments: views.map(publicEnvironment) });
});

export const POST = sessionApiRoute("agents.manage", true, async ({ principal, request }) => {
    // i18n-ignore: API status bodies read by programs, in English like the rest of the API
    if (!(await mayWrite(principal.userId))) throw new SessionApiRefusal(429, "Too many changes to environments. Try again in a minute.");
    const created = await store.createEnvironment(actorForScopes(principal.userId, principal.scopes), await readBody(request));
    if ("problem" in created) {
        const refused = refusalAnswer(created);
        throw new SessionApiRefusal(refused.status, refused.message);
    }
    return answer({ environment: publicEnvironment(created.view) }, 201);
});

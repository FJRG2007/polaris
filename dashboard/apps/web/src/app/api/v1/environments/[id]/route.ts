/**
 * GET    /api/v1/environments/{id} - one environment this key's owner may use.
 * PUT    /api/v1/environments/{id} - change it, whole; secrets as changes
 *        (`secrets.set`, `secrets.remove`), since none is ever read back.
 * DELETE /api/v1/environments/{id} - delete it; refused while a session that
 *        has not ended runs in it.
 */

import { readBody } from "@/lib/deploy/api/http";
import * as store from "@/lib/agents/environments/store";
import { actorForScopes, mayWrite, publicEnvironment, refusalAnswer } from "@/lib/agents/environments/service";
import { SessionApiRefusal, answer, sessionApiRoute, type SessionRouteContext } from "@/lib/agents/session-api-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idOf(context: SessionRouteContext): string {
    const id = context.params.id ?? "";
    // i18n-ignore: API status bodies read by programs, in English like the rest of the API
    if (!UUID.test(id)) throw new SessionApiRefusal(404, "No environment with that id that this key can use.");
    return id.toLowerCase();
}

function refuse(refusal: Parameters<typeof refusalAnswer>[0]): never {
    const refused = refusalAnswer(refusal);
    throw new SessionApiRefusal(refused.status, refused.message);
}

async function budget(userId: string): Promise<void> {
    // i18n-ignore: as above
    if (!(await mayWrite(userId))) throw new SessionApiRefusal(429, "Too many changes to environments. Try again in a minute.");
}

export const GET = sessionApiRoute("agents.read", false, async (context) => {
    const view = await store.getEnvironment(actorForScopes(context.principal.userId, context.principal.scopes), idOf(context));
    if (!view) refuse({ problem: "notFound" });
    return answer({ environment: publicEnvironment(view) });
});

export const PUT = sessionApiRoute("agents.manage", true, async (context) => {
    const id = idOf(context);
    await budget(context.principal.userId);
    const updated = await store.updateEnvironment(
        actorForScopes(context.principal.userId, context.principal.scopes),
        id,
        await readBody(context.request)
    );
    if ("problem" in updated) refuse(updated);
    return answer({ environment: publicEnvironment(updated.view) });
});

export const DELETE = sessionApiRoute("agents.manage", true, async (context) => {
    const id = idOf(context);
    await budget(context.principal.userId);
    const deleted = await store.deleteEnvironment(actorForScopes(context.principal.userId, context.principal.scopes), id);
    if ("problem" in deleted) refuse(deleted);
    return answer({ deleted: true });
});

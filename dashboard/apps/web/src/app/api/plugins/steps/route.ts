/**
 * GET /api/plugins/steps - what a custom action's Polaris steps can be set to:
 * the actions of the catalog the signed-in person may use, the first page of
 * their automations, and whether they may run one at all. Read by the custom
 * action editor (`account/plugins/plugin-actions.tsx`) as it opens.
 */

import { apiUser } from "@/lib/api-session";
import { sameOriginRead } from "@/lib/same-origin";
import { deviceDialActions, deviceStepActions, deviceStepAutomations, deviceStepCaller, mayRunAutomations } from "@/lib/deck/device-steps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    if (!sameOriginRead(request)) return Response.json({ error: "refused" }, { status: 403 });
    const user = await apiUser();
    if (user instanceof Response) return user;
    const caller = await deviceStepCaller(user);
    const [actions, dials, automations] = await Promise.all([deviceStepActions(caller), deviceDialActions(caller), deviceStepAutomations(caller, "", 0)]);
    return Response.json(
        { actions, dials, automations, canRunAutomations: mayRunAutomations(caller) },
        { headers: { "cache-control": "private, no-store" } }
    );
}

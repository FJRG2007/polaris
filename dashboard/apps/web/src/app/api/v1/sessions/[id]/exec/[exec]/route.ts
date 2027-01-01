/**
 * GET /api/v1/sessions/{id}/exec/{exec} - where a command stands and what it
 * said from an offset on. DELETE ends it, with everything it started.
 */

import * as sdk from "@polaris/sdk";
import { answer } from "@/lib/agents/session-api-http";
import { killExec, readExec } from "@/lib/agents/session-machine";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = sessionMachineRoute(async (context, session) => {
    const query = sdk.execQuery.parse(Object.fromEntries(context.url.searchParams));
    return answer(await readExec(session.id, context.params.exec ?? "", query));
});

export const DELETE = sessionMachineRoute(async (context, session) => {
    await killExec(session.id, context.params.exec ?? "");
    return answer({ ended: true });
});

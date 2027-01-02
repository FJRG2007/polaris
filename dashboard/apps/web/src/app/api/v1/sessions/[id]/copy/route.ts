/**
 * POST /api/v1/sessions/{id}/copy - start up to five sessions on copies of this
 * one's machine, each with the task given.
 */

import * as sdk from "@polaris/sdk";
import { recordAudit } from "@/lib/audit-service";
import { readBody } from "@/lib/deploy/api/http";
import { answer } from "@/lib/agents/session-api-http";
import { copySessionMachine } from "@/lib/agents/session-copy";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = sessionMachineRoute(async (context, session) => {
    const body = sdk.copyBody.parse(await readBody(context.request));
    await copySessionMachine({ userId: context.principal.userId }, session, body);
    await recordAudit({
        actorId: context.principal.userId,
        action: "agents.machine.copy",
        targetType: "agentSession",
        targetId: session.id,
        metadata: { count: body.count, via: "api" }
    });
    return answer({ copying: body.count }, 202);
});

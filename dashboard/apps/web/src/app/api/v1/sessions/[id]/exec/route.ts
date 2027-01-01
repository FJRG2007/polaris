/**
 * POST /api/v1/sessions/{id}/exec - run a command on a session's machine. It
 * answers when the command ends or the wait is over, whichever is first; one
 * still going is followed at exec/{exec}.
 */

import * as sdk from "@polaris/sdk";
import { redact } from "@/lib/client-error";
import { recordAudit } from "@/lib/audit-service";
import { readBody } from "@/lib/deploy/api/http";
import { answer } from "@/lib/agents/session-api-http";
import { startExec } from "@/lib/agents/session-machine";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AUDIT_COMMAND_MAX = 500;

export const POST = sessionMachineRoute(async (context, session) => {
    const body = sdk.execBody.parse(await readBody(context.request));
    const started = await startExec(session.id, body);
    await recordAudit({
        actorId: context.principal.userId,
        action: "agents.session.exec",
        targetType: "agentSession",
        targetId: session.id,
        // Without what looks like a secret: this record outlives the session.
        metadata: { command: redact(body.command.slice(0, AUDIT_COMMAND_MAX)), via: "api" }
    });
    return answer(started, 201);
});

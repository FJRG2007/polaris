/**
 * POST /api/v1/sessions/{id}/exec - run a command on a session's machine. It
 * answers when the command ends or the wait is over, whichever is first; one
 * still going is followed at exec/{exec}.
 */

import * as sdk from "@polaris/sdk";
import { readBody } from "@/lib/deploy/api/http";
import { answer } from "@/lib/agents/session-api-http";
import { startExec } from "@/lib/agents/session-machine";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = sessionMachineRoute(async (context, session) => {
    const body = sdk.execBody.parse(await readBody(context.request));
    return answer(await startExec(session.id, body), 201);
});

/**
 * GET  /api/v1/sessions/{id}/permission - what the session is waiting on.
 * POST /api/v1/sessions/{id}/permission - answer it, as the session page does.
 */

import * as sdk from "@polaris/sdk";
import * as core from "@polaris/core";
import { readBody } from "@/lib/deploy/api/http";
import * as permissions from "@/lib/agents/session-permissions";
import { answer, SessionApiRefusal, sessionApiRoute, sessionFor } from "@/lib/agents/session-api-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REFUSALS = {
    // i18n-ignore: API status bodies read by programs, in English like the rest of the API
    gone: [404, "That session is not waiting on that request."],
    // i18n-ignore: as above
    expired: [409, "That request timed out. The agent asks again in its terminal."],
    // i18n-ignore: as above
    answered: [409, "That request was already answered."]
} as const;

export const GET = sessionApiRoute("agents.read", false, async (context) => {
    const session = await sessionFor(context);
    const pending = core.isSessionOver(session.state) ? null : await permissions.pendingPermission(session.id);
    if (!pending) return answer({ request: null });
    const ask = pending.ask;
    return answer({
        request: {
            id: pending.id,
            kind: ask?.kind ?? "permission",
            tool: pending.tool,
            detail: ask?.kind === "plan" ? ask.plan : pending.detail,
            questions:
                ask?.kind === "question"
                    ? ask.questions.map((entry) => ({
                          question: entry.question,
                          multiSelect: entry.multiSelect ?? false,
                          options: entry.options.map((option) => option.label)
                      }))
                    : []
        }
    });
});

export const POST = sessionApiRoute("agents.manage", true, async (context) => {
    const session = await sessionFor(context);
    const body = sdk.answerPermissionBody.parse(await readBody(context.request));
    const said = {
        ...(body.answers ? { answers: body.answers } : {}),
        ...(body.feedback ? { feedback: body.feedback } : {})
    };
    const outcome = await permissions.answerPermission(
        body.requestId,
        body.choice,
        context.principal.userId,
        // Only a request of the session this key just reached, while it runs.
        async (owner) => owner === session.id && !core.isSessionOver(session.state),
        Object.keys(said).length > 0 ? said : null
    );
    if (!outcome.ok) {
        const [status, message] = REFUSALS[outcome.reason];
        throw new SessionApiRefusal(status, message);
    }
    return answer({ status: outcome.status });
});

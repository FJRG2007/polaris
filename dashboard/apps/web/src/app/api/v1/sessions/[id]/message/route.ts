/**
 * POST /api/v1/sessions/{id}/message - a message into a session the key's
 * owner started, optionally from another of theirs (`from`). Unlike `prompt`
 * it never types into a running turn: it waits behind it, and a session that
 * ended starts again with it - except one somebody stopped, which only its
 * person starts again.
 */

import { z } from "zod";
import { readBody } from "@/lib/deploy/api/http";
import { sendBetweenSessions } from "@/lib/agents/session-lifecycle";
import { sessionMessageBody } from "@/lib/agents/session-lifecycle-shared";
import { SessionApiRefusal, answer, sessionApiRoute } from "@/lib/agents/session-api-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REFUSALS: Record<string, [number, string]> = {
    // i18n-ignore: API status bodies read by programs
    notFound: [404, "Both sessions have to be ones you started."],
    // i18n-ignore: as above
    gone: [404, "No session with that id that you started."],
    // i18n-ignore: as above
    self: [409, "A session cannot message itself."],
    // i18n-ignore: as above
    kept: [409, "That session's work is held in its container, so it cannot start again yet."],
    // i18n-ignore: as above
    queueFull: [409, "That session's queue is full."],
    // i18n-ignore: as above
    stopped: [409, "That session was stopped; only its person can start it again."],
    // i18n-ignore: as above
    failed: [409, "The session did not take the message."]
};

export const POST = sessionApiRoute("agents.manage", true, async (context) => {
    const body = sessionMessageBody.parse(await readBody(context.request));
    const id = z.string().uuid().safeParse(context.params.id);
    if (!id.success) throw new SessionApiRefusal(...REFUSALS.gone!);
    const result = await sendBetweenSessions(
        context.principal.userId,
        body.from,
        id.data,
        body.text
    );
    if ("refusal" in result)
        throw new SessionApiRefusal(...(REFUSALS[result.refusal] ?? REFUSALS.failed!));
    return answer({ delivery: result.outcome });
});

/**
 * POST /api/v1/sessions/{id}/tags - add and remove the key owner's own tags on
 * a session they started.
 */

import { z } from "zod";
import { readBody } from "@/lib/deploy/api/http";
import { editSessionTags } from "@/lib/agents/session-tags";
import { SESSION_TAGS_MAX, sessionTagSchema, sessionTagsBody } from "@/lib/agents/session-lifecycle-shared";
import { SessionApiRefusal, answer, sessionApiRoute } from "@/lib/agents/session-api-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = sessionApiRoute("agents.manage", true, async (context) => {
    const raw = sessionTagsBody.parse(await readBody(context.request));
    const body = { add: raw.add.map((tag) => sessionTagSchema.parse(tag)), remove: raw.remove.map((tag) => sessionTagSchema.parse(tag)) };
    const id = z.string().uuid().safeParse(context.params.id);
    // i18n-ignore: API status bodies read by programs
    if (!id.success) throw new SessionApiRefusal(404, "No session with that id that you started.");
    const result = await editSessionTags(context.principal.userId, id.data, body);
    if ("refusal" in result)
        throw new SessionApiRefusal(
            result.refusal === "notFound" ? 404 : 409,
            result.refusal === "notFound"
                ? // i18n-ignore: as above
                  "No session with that id that you started."
                : result.refusal === "tooMany"
                  ? // i18n-ignore: as above
                    `A session holds at most ${SESSION_TAGS_MAX} tags.`
                  : // i18n-ignore: as above
                    "The tags changed while this ran. Try again."
        );
    return answer({ tags: result.tags });
});

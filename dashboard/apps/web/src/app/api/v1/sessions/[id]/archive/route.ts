/**
 * POST /api/v1/sessions/{id}/archive - archive a finished session the key's
 * owner started, or bring an archived one back (`archived: false`).
 */

import { z } from "zod";
import { sessionArchiveBody } from "@/lib/agents/session-lifecycle-shared";
import { readBody } from "@/lib/deploy/api/http";
import { setArchived } from "@/lib/agents/session-lifecycle";
import { SessionApiRefusal, answer, sessionApiRoute } from "@/lib/agents/session-api-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = sessionApiRoute("agents.manage", true, async (context) => {
    const body = sessionArchiveBody.parse(await readBody(context.request));
    const id = z.string().uuid().safeParse(context.params.id);
    if (!id.success || !(await setArchived(context.principal.userId, id.data, body.archived)))
        throw new SessionApiRefusal(
            409,
            body.archived
                ? // i18n-ignore: API status bodies read by programs
                  "No finished, unarchived session with that id that you started."
                : // i18n-ignore: as above
                  "No archived session with that id that you started."
        );
    return answer({ archived: body.archived });
});

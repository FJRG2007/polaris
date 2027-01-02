/**
 * PUT /api/v1/apps/{id} - change one of this account's AI apps. A field left
 * out keeps what is stored.
 */

import { z } from "zod";
import { saveApp } from "@/lib/polar/gateway/app-api";
import { answer, SessionApiRefusal } from "@/lib/agents/session-api-http";
import { appApiRoute, readAppBody } from "@/lib/polar/gateway/app-api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = appApiRoute(true, async ({ principal, request, params }) => {
    const id = z.string().uuid().safeParse(params.id);
    // i18n-ignore: API status body read by programs
    if (!id.success) throw new SessionApiRefusal(404, "No such app.");
    return answer({ app: await saveApp(principal.userId, id.data, await readAppBody(request)) });
});

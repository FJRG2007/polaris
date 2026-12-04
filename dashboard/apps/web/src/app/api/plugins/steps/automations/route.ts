/**
 * GET /api/plugins/steps/automations?query=&offset= - one page of the
 * automations the signed-in person can see, for the picker of a custom
 * action's "Run an automation" step as somebody types or scrolls.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { sameOriginRead } from "@/lib/same-origin";
import { deviceStepAutomations, deviceStepCaller } from "@/lib/deck/device-steps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    query: z.string().trim().max(200).default(""),
    offset: z.coerce.number().int().min(0).max(100_000).default(0)
});

export async function GET(request: Request): Promise<Response> {
    if (!sameOriginRead(request)) return Response.json({ error: "refused" }, { status: 403 });
    const user = await apiUser();
    if (user instanceof Response) return user;
    const params = new URL(request.url).searchParams;
    const asked = querySchema.safeParse({ query: params.get("query") ?? undefined, offset: params.get("offset") ?? undefined });
    if (!asked.success) return Response.json({ error: "bad-request" }, { status: 400 });
    const page = await deviceStepAutomations(await deviceStepCaller(user), asked.data.query, asked.data.offset);
    return Response.json(page, { headers: { "cache-control": "private, no-store" } });
}

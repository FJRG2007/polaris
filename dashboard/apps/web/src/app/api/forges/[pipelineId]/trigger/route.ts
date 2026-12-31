/**
 * Start a pipeline over the API, with an account API key that may manage the
 * system. The pipeline needs its API trigger on.
 */

import { z } from "zod";
import { requireApiKey } from "@/lib/api-key-auth";
import { triggerByApi } from "@/lib/forges/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
    branch: z
        .string()
        .trim()
        .max(250)
        .regex(/^[^-\s~^:?*[\\][^\s~^:?*[\\]*$/)
        .optional()
});

export async function POST(
    request: Request,
    { params }: { params: Promise<{ pipelineId: string }> }
): Promise<Response> {
    const principal = await requireApiKey(request, "system.manage");
    if (principal instanceof Response) return principal;
    const id = z.string().uuid().safeParse((await params).pipelineId);
    const text = await request.text();
    let json: unknown = {};
    try {
        if (text.trim()) json = JSON.parse(text.slice(0, 2000));
    } catch {
        return new Response(null, { status: 400 });
    }
    const body = bodySchema.safeParse(json);
    if (!id.success || !body.success) return new Response(null, { status: 400 });
    const run = await triggerByApi(principal.userId, id.data, body.data.branch).catch(() => null);
    return run ? Response.json({ run }, { status: 202 }) : new Response(null, { status: 404 });
}

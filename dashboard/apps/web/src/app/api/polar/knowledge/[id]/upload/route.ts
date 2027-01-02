/**
 * POST /api/polar/knowledge/<id>/upload?name=<file name> - one file added to a
 * collection. The body is the file; it is read later, in the background.
 */

import { z } from "zod";
import { sameOrigin } from "@/lib/same-origin";
import { polarCaller } from "@/lib/polar/access";
import { NextResponse } from "next/server";
import { afterResponse } from "@/lib/after-response";
import { readCappedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit-service";
import { readable } from "@/lib/polar/knowledge/extract";
import { addFile, KnowledgeRefusal } from "@/lib/polar/knowledge/service";
import { FILE_MAX_BYTES, knowledgeIdSchema } from "@/lib/polar/knowledge/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({ name: z.string().trim().min(1).max(255) });

const refused = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    if (!sameOrigin(request)) return refused("not_allowed", 403);
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refused("not_allowed", 403);
    if (!(await rateLimit(`polar-knowledge-upload:${user.id}`, 60, 60_000)).ok) return refused("failed", 429);

    const id = knowledgeIdSchema.safeParse((await context.params).id);
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!id.success || !query.success) return refused("invalid", 400);
    if (!readable(query.data.name)) return refused("unsupported", 415);
    const bytes = await readCappedBody(request, FILE_MAX_BYTES);
    if (!bytes) return refused("too_large", 413);
    if (bytes.byteLength === 0) return refused("no_text", 400);
    try {
        await addFile(user.id, id.data, query.data.name, bytes);
    } catch (error) {
        if (error instanceof KnowledgeRefusal) return refused(error.code, error.code === "gone" ? 404 : 403);
        console.error("polar knowledge: could not keep a file", error);
        return refused("failed", 503);
    }
    afterResponse(async () => {
        const { runKnowledgePass } = await import("@/lib/polar/knowledge/ingest");
        await runKnowledgePass();
    });
    return NextResponse.json({ ok: true });
}

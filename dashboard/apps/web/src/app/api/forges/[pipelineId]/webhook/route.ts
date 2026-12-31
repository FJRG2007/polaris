/**
 * Where a forge delivers a pipeline's events. Authenticated by the secret the
 * hook was made with; an unknown pipeline and a wrong signature answer alike.
 */

import { z } from "zod";
import { receiveDelivery } from "@/lib/forges/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The largest delivery read; a push of many commits stays well under it. */
const BODY_MAX = 5 * 1024 * 1024;

export async function POST(
    request: Request,
    { params }: { params: Promise<{ pipelineId: string }> }
): Promise<Response> {
    const id = z.string().uuid().safeParse((await params).pipelineId);
    if (!id.success) return new Response(null, { status: 401 });
    if (Number(request.headers.get("content-length") ?? 0) > BODY_MAX)
        return new Response(null, { status: 413 });
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > BODY_MAX) return new Response(null, { status: 413 });
    const { status, queued } = await receiveDelivery(id.data, request.headers, body);
    return status === 200 ? Response.json({ queued }) : new Response(null, { status });
}

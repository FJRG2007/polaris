/**
 * POST /api/polar/attachments?name=<file name>&for=session - one picture or
 * file for a message to Polar. The body is the file; its Content-Type says what
 * it is. `for=session` is a file for a coding agent, which may be larger.
 * Answers the address the message names it by.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { readCappedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit-service";
import {
    acceptedType,
    storePolarAttachment,
    POLAR_ATTACHMENT_MAX_BYTES
} from "@/lib/polar/attachments";
import { POLAR_SESSION_ATTACHMENT_MAX_BYTES } from "@/lib/polar/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    name: z.string().trim().min(1).max(255),
    for: z.enum(["session"]).optional()
});

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-upload:${user.id}`, 30, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const mediaType = acceptedType(request.headers.get("content-type"));
    if (!mediaType) return NextResponse.json({ error: "unsupported_type" }, { status: 415 });

    const most = query.data.for ? POLAR_SESSION_ATTACHMENT_MAX_BYTES : POLAR_ATTACHMENT_MAX_BYTES;
    const file = { userId: user.id, name: query.data.name, mediaType };
    // A sender that says how much it sends is streamed straight to storage; one
    // that does not is read up to the ordinary limit and refused past it.
    const announced = request.headers.get("content-length") ?? "";
    let content: { bytes: Uint8Array } | { body: ReadableStream<Uint8Array>; size: number };
    if (/^\d{1,15}$/.test(announced) && request.body) {
        const size = Number(announced);
        if (size > most) return NextResponse.json({ error: "too_large" }, { status: 413 });
        if (size === 0) return NextResponse.json({ error: "invalid" }, { status: 400 });
        content = { body: request.body, size };
    } else {
        const bytes = await readCappedBody(request, POLAR_ATTACHMENT_MAX_BYTES);
        if (!bytes) return NextResponse.json({ error: "too_large" }, { status: 413 });
        if (bytes.byteLength === 0) return NextResponse.json({ error: "invalid" }, { status: 400 });
        content = { bytes };
    }
    try {
        return NextResponse.json({ file: await storePolarAttachment({ ...file, ...content }) });
    } catch (error) {
        console.error("polar: could not store an attachment", error);
        return NextResponse.json({ error: "storage_failed" }, { status: 503 });
    }
}

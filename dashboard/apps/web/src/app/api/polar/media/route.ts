/**
 * GET: one page of what this person made, newest first (`?kind=`, `?cursor=`).
 * POST: make a picture, start a video, or take an attached picture to edit it.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import * as service from "@/lib/polar/media/service";
import { mediaRequestSchema } from "@/lib/polar/media/shared";
import { mediaCaller, mediaRefused } from "./reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    kind: z.enum(["image", "video"]).nullable(),
    cursor: z.string().uuid().nullable()
});

export async function GET(request: Request): Promise<Response> {
    const user = await mediaCaller(false);
    if (user instanceof NextResponse) return user;
    const params = new URL(request.url).searchParams;
    const query = querySchema.safeParse({
        kind: params.get("kind"),
        cursor: params.get("cursor")
    });
    if (!query.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    try {
        return NextResponse.json(await service.listMedia(user.id, query.data));
    } catch (error) {
        return mediaRefused(error);
    }
}

export async function POST(request: Request): Promise<Response> {
    const user = await mediaCaller(true);
    if (user instanceof NextResponse) return user;
    const body = mediaRequestSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const actor = { userId: user.id };
    try {
        if (body.data.action === "import") {
            return NextResponse.json({
                item: await service.importPicture(actor, body.data.attachmentId)
            });
        }
        const input = { ...body.data, threadId: null };
        const item =
            body.data.action === "video"
                ? await service.startVideo(actor, { ...body.data, threadId: null })
                : // Not tied to the request: leaving the page still keeps the picture.
                  await service.generatePicture(actor, input);
        return NextResponse.json({ item });
    } catch (error) {
        return mediaRefused(error);
    }
}

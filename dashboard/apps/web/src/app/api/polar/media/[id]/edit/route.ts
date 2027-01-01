/** POST: a new version of one picture, from what the editor marked. */

import { z } from "zod";
import { NextResponse } from "next/server";
import * as service from "@/lib/polar/media/service";
import { mediaEditSchema } from "@/lib/polar/media/shared";
import { readCappedBody } from "@/lib/request-body";
import { mediaCaller, mediaRefused } from "../../reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The picture, its mask and its marked copy, as base64. */
const BODY_MAX = 40 * 1024 * 1024;

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await mediaCaller(true);
    if (user instanceof NextResponse) return user;
    const id = z
        .string()
        .uuid()
        .safeParse((await params).id);
    if (!id.success) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const bytes = await readCappedBody(request, BODY_MAX);
    if (!bytes) return NextResponse.json({ error: "too_large" }, { status: 413 });
    let raw: unknown = null;
    try {
        raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        raw = null;
    }
    const body = mediaEditSchema.safeParse(raw);
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    try {
        return NextResponse.json({
            item: await service.editPicture({ userId: user.id }, id.data, body.data)
        });
    } catch (error) {
        return mediaRefused(error);
    }
}

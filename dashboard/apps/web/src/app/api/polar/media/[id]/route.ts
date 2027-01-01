/**
 * GET: one item with all its versions. POST: stop a job still running.
 * DELETE: the item and every version made from the same original.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import * as service from "@/lib/polar/media/service";
import { mediaCaller, mediaRefused } from "../reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();
type Params = { params: Promise<{ id: string }> };

async function answer(
    params: Params["params"],
    change: boolean,
    run: (userId: string, id: string) => Promise<unknown>
): Promise<Response> {
    const user = await mediaCaller(change);
    if (user instanceof NextResponse) return user;
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NextResponse.json({ error: "not_found" }, { status: 404 });
    try {
        return NextResponse.json(await run(user.id, id.data));
    } catch (error) {
        return mediaRefused(error);
    }
}

export async function GET(_request: Request, { params }: Params): Promise<Response> {
    return answer(params, false, service.mediaDetail);
}

export async function POST(_request: Request, { params }: Params): Promise<Response> {
    return answer(params, true, async (userId, id) => ({
        item: await service.cancelMedia(userId, id)
    }));
}

export async function DELETE(_request: Request, { params }: Params): Promise<Response> {
    return answer(params, true, async (userId, id) => {
        await service.deleteMedia(userId, id);
        return { ok: true };
    });
}

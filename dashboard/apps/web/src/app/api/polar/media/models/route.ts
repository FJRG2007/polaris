/** GET: the image and video models this person can use, and their defaults.
 *  PUT: the defaults. */

import { NextResponse } from "next/server";
import * as service from "@/lib/polar/media/service";
import { mediaSettingsSchema } from "@/lib/polar/media/shared";
import { mediaCaller, mediaRefused } from "../reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await mediaCaller(false);
    if (user instanceof NextResponse) return user;
    try {
        return NextResponse.json(await service.mediaModels({ userId: user.id }));
    } catch (error) {
        return mediaRefused(error);
    }
}

export async function PUT(request: Request): Promise<Response> {
    const user = await mediaCaller(true);
    if (user instanceof NextResponse) return user;
    const body = mediaSettingsSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    try {
        return NextResponse.json({
            settings: await service.saveMediaSettings(user.id, body.data)
        });
    } catch (error) {
        return mediaRefused(error);
    }
}

/**
 * POST /api/cast/tv-screen - starts showing the caller's screen on one of their
 * own TVs, and hands back the seat to publish it from.
 */

import { smallJson } from "@/lib/tv/show/small-json";
import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { shareScreen } from "@/lib/tv/show/service";
import { rateLimit } from "@/lib/rate-limit-service";
import { showRefusalResponse } from "@/lib/tv/show/refusal-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ tv: z.string().uuid(), title: z.string().trim().min(1).max(200) });

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const body = bodySchema.safeParse(await smallJson(request));
    if (!body.success) return showRefusalResponse("notYourTv");
    const throttle = await rateLimit(`tv-show:${user.id}`, 30, 60_000);
    if (!throttle.ok) return showRefusalResponse("tooMany");
    try {
        const { tv, title } = body.data;
        return NextResponse.json(await shareScreen({ userId: user.id, keyId: tv, title }));
    } catch (error) {
        return showRefusalResponse(error);
    }
}

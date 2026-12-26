/**
 * The call screen's "Join from the room's TV".
 *
 * GET says which of the caller's TVs could hold the call and what is on one of
 * them for it now; POST puts the call there. Both are the caller's own TVs only,
 * and putting a call up takes a live seat in it (`lib/tv/show/service`).
 */

import { z } from "zod";
import { can } from "@polaris/auth";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { smallJson } from "@/lib/tv/show/small-json";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { showRefusalResponse } from "@/lib/tv/show/refusal-response";
import { showMeeting, showsOf, showTvs } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({ meetingId: z.string().uuid() });
const bodySchema = z.object({ tv: z.string().uuid(), meetingId: z.string().uuid() });

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return new Response(null, { status: 400 });
    const tvs = await showTvs(user.id);
    // The newest one, ended or not: one that failed says why.
    const session =
        showsOf(user.id)
            .filter((one) => one.meetingId === query.data.meetingId)
            .at(-1) ?? null;
    return NextResponse.json({ tvs, session }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const body = bodySchema.safeParse(await smallJson(request));
    if (!body.success) return showRefusalResponse("notInCall");
    if (!(await can(user.id, "chat.use")) || !(await can(user.id, "chat.call"))) {
        return showRefusalResponse("notInCall");
    }
    const throttle = await rateLimit(`tv-show:${user.id}`, 30, 60_000);
    if (!throttle.ok) return showRefusalResponse("tooMany");
    try {
        const t = await readerWords("cast");
        const session = await showMeeting({
            userId: user.id,
            keyId: body.data.tv,
            meetingId: body.data.meetingId,
            fallbackTitle: t("tv.meeting.title")
        });
        return NextResponse.json({ session });
    } catch (error) {
        return showRefusalResponse(error);
    }
}

/**
 * POST /api/cast/tv-upload?tv=&name=&type= - a file picked on a phone or computer,
 * sent as the request body, shown on one of the caller's own TVs. The file is
 * kept only while it is on screen (`lib/tv/show/uploads`).
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { wasTooLarge } from "@/lib/stream-cap";
import { saveUpload } from "@/lib/tv/show/uploads";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { showTvs, showUpload } from "@/lib/tv/show/service";
import { showRefusalResponse } from "@/lib/tv/show/refusal-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    tv: z.string().uuid(),
    name: z.string().trim().min(1).max(200),
    // What the browser says the file is, for a name that does not say it.
    type: z
        .string()
        .trim()
        .toLowerCase()
        .max(100)
        .regex(/^[a-z]+\/[a-z0-9.+-]+$/)
        .optional()
        .catch(undefined)
});

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success || !request.body) return showRefusalResponse("cannotShow");
    const throttle = await rateLimit(`tv-upload:${user.id}`, 30, 60 * 60_000);
    if (!throttle.ok) return showRefusalResponse("tooMany");
    // Before a byte is written: an upload only ever goes to a TV of the caller's.
    if (!(await showTvs(user.id)).some((tv) => tv.keyId === query.data.tv)) {
        return showRefusalResponse("notYourTv");
    }
    let upload;
    try {
        upload = await saveUpload(query.data.name, request.body, undefined, query.data.type);
    } catch (error) {
        if (!wasTooLarge(error)) throw error;
        const t = await readerWords("cast");
        return NextResponse.json({ error: t("tv.errors.tooLarge") }, { status: 413 });
    }
    if (!upload) return showRefusalResponse("cannotShow");
    try {
        const session = await showUpload({
            userId: user.id,
            keyId: query.data.tv,
            upload,
            title: query.data.name
        });
        return NextResponse.json({ session });
    } catch (error) {
        return showRefusalResponse(error);
    }
}

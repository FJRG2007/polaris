/** The answers every media route gives, so the browser reads one shape. */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { mediaFailureCode } from "@/lib/polar/media/service";
import type { MediaErrorCode } from "@/lib/polar/media/shared";

const STATUS: Partial<Record<MediaErrorCode, number>> = {
    no_model: 409,
    limit: 429,
    rate: 429,
    busy_jobs: 429,
    not_found: 404,
    invalid: 400,
    too_large: 413
};

export function mediaRefused(error: unknown): NextResponse {
    const code = mediaFailureCode(error);
    return NextResponse.json({ error: code }, { status: STATUS[code] ?? 502 });
}

/** The signed-in person, and for a change, one who is not only looking. */
export async function mediaCaller(change: boolean) {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (change && user.viewingAs) {
        return NextResponse.json({ error: "view_as" }, { status: 403 });
    }
    return user;
}

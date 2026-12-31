/** A board's version number, asked by an open board to see it being written. */

import { z } from "zod";
import { NextResponse } from "next/server";
import { boardVersion, requestMayRead } from "@/lib/review-boards/request-reader";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
    const id = z.string().uuid().safeParse((await context.params).id);
    const version = id.success && (await requestMayRead(request, id.data)) ? await boardVersion(id.data) : null;
    return NextResponse.json(
        { version },
        { status: version === null ? 404 : 200, headers: { "cache-control": "no-store" } }
    );
}

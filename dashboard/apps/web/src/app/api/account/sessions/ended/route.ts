/**
 * The caller's own recently ended sessions, a page at a time, read after the
 * sessions screen has painted. Scoped to the signed-in user in the query itself.
 * Node runtime for Prisma.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { readerWords } from "@/lib/i18n/reader-words";
import { decodeEndedCursor, listEndedSessions } from "@/lib/session-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cursorSchema = z.string().max(80).optional();

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;

    const raw = cursorSchema.safeParse(new URL(request.url).searchParams.get("cursor") || undefined);
    const cursor = raw.success && raw.data ? decodeEndedCursor(raw.data) : null;
    if (!raw.success || (raw.data && !cursor)) {
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.invalidRequest") },
            { status: 400 }
        );
    }
    return NextResponse.json(await listEndedSessions(user.id, cursor));
}

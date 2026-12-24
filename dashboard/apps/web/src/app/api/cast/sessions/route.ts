import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { castSourceSchema } from "@/lib/cast/grant";
import { CastRefusal, castSessionsOf, startCast } from "@/lib/cast/cast-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const startSchema = z.object({
    deviceId: z.string().trim().min(1).max(64),
    source: castSourceSchema,
    title: z.string().trim().min(1).max(200)
});

export async function GET(): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    return NextResponse.json({ sessions: castSessionsOf(user.id) });
}

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const parsed = startSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
        return NextResponse.json({ error: "Choose a device and something to play." }, { status: 400 });
    }
    try {
        return NextResponse.json({ session: await startCast({ userId: user.id, ...parsed.data }) });
    } catch (error) {
        if (error instanceof CastRefusal) return NextResponse.json({ error: error.message, code: error.code }, { status: 422 });
        throw error;
    }
}

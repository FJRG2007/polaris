import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { CastRefusal, controlCast } from "@/lib/cast/cast-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const controlSchema = z.discriminatedUnion("command", [
    z.object({ command: z.enum(["play", "pause", "stop"]) }),
    z.object({ command: z.literal("seek"), to: z.number().finite().min(0).max(86_400) }),
    z.object({ command: z.literal("volume"), level: z.number().finite().min(0).max(100) }),
    z.object({ command: z.literal("mute"), muted: z.boolean() })
]);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const parsed = controlSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "That is not a control." }, { status: 400 });
    const { id } = await context.params;
    try {
        return NextResponse.json({ session: await controlCast(user.id, id, parsed.data) });
    } catch (error) {
        if (error instanceof CastRefusal) return NextResponse.json({ error: error.message }, { status: 422 });
        throw error;
    }
}

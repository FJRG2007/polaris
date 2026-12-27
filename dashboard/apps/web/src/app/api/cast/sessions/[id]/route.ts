import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { CastRefusal, controlCast, type CastControl } from "@/lib/cast/cast-service";
import { controlShow, tvShows } from "@/lib/tv/show/service";
import { showRefusalResponse } from "@/lib/tv/show/refusal-response";
import { ROOM_LAYOUTS } from "@/lib/tv/show/room";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const controlSchema = z.discriminatedUnion("command", [
    z.object({ command: z.enum(["play", "pause", "stop"]) }),
    z.object({ command: z.enum(["next", "previous"]) }),
    z.object({ command: z.literal("goto"), page: z.number().int().min(1).max(100_000) }),
    z.object({ command: z.literal("seek"), to: z.number().finite().min(0).max(86_400) }),
    z.object({ command: z.literal("volume"), level: z.number().finite().min(0).max(100) }),
    z.object({ command: z.literal("mute"), muted: z.boolean() }),
    z.object({ command: z.literal("layout"), layout: z.enum(ROOM_LAYOUTS) })
]);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const parsed = controlSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "That is not a control." }, { status: 400 });
    const { id } = await context.params;
    const control = parsed.data;
    if (tvShows.get(id)) {
        try {
            return NextResponse.json({ session: controlShow(user.id, id, control) });
        } catch (error) {
            return showRefusalResponse(error);
        }
    }
    // Pages and call layouts are a Polaris TV's: a cast device has neither.
    if (
        control.command === "next" ||
        control.command === "previous" ||
        control.command === "goto" ||
        control.command === "layout"
    ) {
        return NextResponse.json({ error: "That is not a control." }, { status: 400 });
    }
    try {
        return NextResponse.json({ session: await controlCast(user.id, id, control as CastControl) });
    } catch (error) {
        if (error instanceof CastRefusal) return NextResponse.json({ error: error.message }, { status: 422 });
        throw error;
    }
}

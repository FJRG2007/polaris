import { z } from "zod";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { castSourceSchema } from "@/lib/cast/grant";
import { CastRefusal, castSessionsOf, startCast } from "@/lib/cast/cast-service";
import { showRefusalResponse } from "@/lib/tv/show/refusal-response";
import { showOffice, showSource, showsOf, TV_PREFIX } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const startSchema = z.object({
    deviceId: z.string().trim().min(1).max(64),
    // A Polaris presentation is something only a Polaris TV can be sent.
    source: z.union([
        castSourceSchema,
        z.object({ kind: z.literal("office"), documentId: z.string().min(1).max(100) })
    ]),
    title: z.string().trim().min(1).max(200)
});

export async function GET(): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    return NextResponse.json({ sessions: [...showsOf(user.id), ...castSessionsOf(user.id)] });
}

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const parsed = startSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
        return NextResponse.json({ error: "Choose a device and something to play." }, { status: 400 });
    }
    const { deviceId, source, title } = parsed.data;
    if (deviceId.startsWith(TV_PREFIX)) {
        const keyId = z.string().uuid().safeParse(deviceId.slice(TV_PREFIX.length));
        if (!keyId.success) return showRefusalResponse("notYourTv");
        try {
            const to = { userId: user.id, keyId: keyId.data };
            const session =
                source.kind === "office"
                    ? await showOffice({ ...to, documentId: source.documentId })
                    : await showSource({ ...to, source, title });
            return NextResponse.json({ session });
        } catch (error) {
            return showRefusalResponse(error);
        }
    }
    if (source.kind === "office") return showRefusalResponse("cannotShow");
    try {
        return NextResponse.json({ session: await startCast({ userId: user.id, deviceId, source, title }) });
    } catch (error) {
        if (error instanceof CastRefusal) return NextResponse.json({ error: error.message, code: error.code }, { status: 422 });
        throw error;
    }
}

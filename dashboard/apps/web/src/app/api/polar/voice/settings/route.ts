/**
 * The person's voice settings: GET answers them with the providers their own
 * keys can call on; PATCH changes some and answers the result.
 */

import { NextResponse } from "next/server";
import { LIVE_VOICE_PROVIDERS } from "@/lib/polar/live-voice";
import { polarAccessFor, polarCaller, polarKeySources } from "@/lib/polar/access";
import { voiceSettingsPatchSchema, type VoiceSetup } from "@/lib/polar/voice-models";
import { polarVoiceSettings, setPolarVoiceSettings } from "@/lib/polar/voice-settings-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const access = await polarAccessFor(user.id);
    const [settings, sources] = await Promise.all([
        polarVoiceSettings(user.id),
        polarKeySources(user.id, access)
    ]);
    const answer: VoiceSetup = {
        settings,
        providers: LIVE_VOICE_PROVIDERS.filter((slug) => sources.get(slug) === "own")
    };
    return NextResponse.json(answer, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const body = voiceSettingsPatchSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return NextResponse.json(await setPolarVoiceSettings(user.id, body.data));
}

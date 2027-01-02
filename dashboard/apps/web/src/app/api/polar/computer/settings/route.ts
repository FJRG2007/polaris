/** The person's own settings for Polar on their computer. */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { computerSettingsPatchSchema } from "@/lib/polar/computer-settings";
import { computerSettingsOf, saveComputerSettings } from "@/lib/polar/computer-settings-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json(await computerSettingsOf(user.id));
}

export async function PATCH(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const patch = computerSettingsPatchSchema.safeParse(await request.json().catch(() => null));
    if (!patch.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return NextResponse.json(await saveComputerSettings(user.id, patch.data));
}

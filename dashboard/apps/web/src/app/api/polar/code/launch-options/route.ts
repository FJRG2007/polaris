// A person's own arguments and variables for one coding tool.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { wireAnswer } from "@/lib/polar/code-route";
import { launchOptionsSchema } from "@/lib/agents/launch-options";
import { saveLaunchOptions } from "@/lib/agents/launch-options-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const parsed = launchOptionsSchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const options = await saveLaunchOptions(user.id, parsed.data);
    // i18n-ignore: a status body no screen shows
    if (!options) return NextResponse.json({ error: "missing_value" }, { status: 409 });
    return wireAnswer({ options });
}

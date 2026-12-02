/**
 * GET /api/polar/local-models?server=<id> - Polar's local models screen: the
 * servers and the reader's own computers to pick from, the chosen one's
 * models (downloaded, loaded, their memory and speed), its downloads for an
 * administrator, and the reader's presets. Polled while the screen is open.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { localModelsCaller } from "@/lib/polar/local-models/caller";
import { localModelsScreen } from "@/lib/polar/local-models/screen";
import { targetIdSchema } from "@/lib/polar/local-models/targets";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "use");
    if (caller instanceof NextResponse) return caller;
    const asked = new URL(request.url).searchParams.get("server");
    const server = targetIdSchema.safeParse(asked);
    const screen = await localModelsScreen(caller.user.id, caller.admin, server.success ? server.data : null, caller.computers);
    return NextResponse.json(screen, { headers: { "cache-control": "no-store" } });
}

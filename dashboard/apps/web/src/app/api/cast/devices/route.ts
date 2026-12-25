import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { castDevices } from "@/lib/cast/cast-service";
import { showTvs, TV_PREFIX } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The devices something can be played on, the person's own Polaris TVs first.
 * `?fresh=1` scans again. `?only=polaris` skips the network scan, for what only
 * a Polaris TV can show (a PDF, a file from this device).
 */
export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const query = new URL(request.url).searchParams;
    const [tvs, network] = await Promise.all([
        showTvs(user.id),
        query.get("only") === "polaris" ? [] : castDevices(user, query.get("fresh") === "1")
    ]);
    const own = tvs.map((tv) => ({
        id: `${TV_PREFIX}${tv.keyId}`,
        name: tv.name,
        model: "Polaris TV",
        transport: "polaris" as const,
        network: null
    }));
    return NextResponse.json({ devices: [...own, ...network] });
}

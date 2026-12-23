import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { castDevices } from "@/lib/cast/cast-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The devices something can be played on. `?fresh=1` scans again. */
export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const fresh = new URL(request.url).searchParams.get("fresh") === "1";
    return NextResponse.json({ devices: await castDevices(user, fresh) });
}

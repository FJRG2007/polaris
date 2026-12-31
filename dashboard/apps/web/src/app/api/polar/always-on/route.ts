/**
 * GET /api/polar/always-on - the person's always-on agents and the ones shared
 * with them. POST - make one.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { createAlwaysOn, listAlwaysOn } from "@/lib/polar/always-on/service";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json({ agents: await listAlwaysOn(user.id) });
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const org = await polarShelfOrg(user);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const result = await createAlwaysOn(user.id, await request.json().catch(() => null), org.orgId);
    if (typeof result === "string") return NextResponse.json({ error: result }, { status: 400 });
    return NextResponse.json(result, { status: 201 });
}

/**
 * The internet lines of every router for Router > Connectivity. Administrators:
 * it names the network's ports and addresses. Node runtime for Prisma.
 */

import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api-session";
import { lineHistoryReport } from "@/lib/router/alerts/line-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const caller = await apiUser();
    if (caller instanceof Response) return caller;
    if (!caller.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return NextResponse.json({ routers: await lineHistoryReport() });
}

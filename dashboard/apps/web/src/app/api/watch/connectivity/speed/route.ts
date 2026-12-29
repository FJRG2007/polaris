/**
 * The line's speed tests for Router > Connectivity: the latest result, the
 * baseline it is judged against, the history, and the month's data spent.
 *
 * Administrators only, like the rest of the screen. Node runtime for Prisma.
 */

import { NextResponse } from "next/server";
import { apiAdmin } from "@/lib/api-session";
import { speedReport } from "@/lib/connectivity/speed-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const refused = await apiAdmin();
    if (refused instanceof Response) return refused;
    return NextResponse.json(await speedReport());
}

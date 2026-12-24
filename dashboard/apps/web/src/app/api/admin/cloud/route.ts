import { NextResponse } from "next/server";
import { apiAdmin } from "@/lib/api-session";
import { cloudView } from "@/lib/polaris-cloud/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Polaris Cloud as the last scheduled pass left it, for the Remote access card.
 *  Reads stored state only; never calls the service. */
export async function GET(): Promise<Response> {
    const refused = await apiAdmin();
    if (refused instanceof Response) return refused;
    return NextResponse.json(await cloudView());
}

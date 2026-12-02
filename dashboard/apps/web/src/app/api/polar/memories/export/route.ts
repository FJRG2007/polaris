/**
 * The signed-in person's Polar memory notes as a JSON file, the one the
 * import reads back. Their own notes only, every query naming them.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { exportPolarMemories } from "@/lib/polar/memory";
import { downloadTicketHeaders } from "@/lib/download-ticket";

export const dynamic = "force-dynamic";

/** Exports per person per minute: each reads every note. */
const EXPORTS_PER_MINUTE = 10;

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const limited = await rateLimit(`polar-memory-export:${user.id}`, EXPORTS_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const file = await exportPolarMemories(user.id);
    const day = file.exportedAt.slice(0, 10);
    return new Response(JSON.stringify(file, null, 2), {
        headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": `attachment; filename="polar-memory-${day}.json"`,
            "cache-control": "no-store",
            // Tells the page the download has begun (`download-ticket.ts`).
            ...downloadTicketHeaders(request)
        }
    });
}

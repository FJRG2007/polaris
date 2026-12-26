/**
 * The file of a template shared by link. The token is the whole permission; the
 * file holds no secret. Throttled per address.
 */

import { clientIp } from "@/lib/request-context";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { rateLimit } from "@/lib/rate-limit-service";
import { templateByToken } from "@/lib/automations/templates";

export const dynamic = "force-dynamic";

export async function GET(
    request: Request,
    { params }: { params: Promise<{ token: string }> }
): Promise<Response> {
    const limit = await rateLimit(
        `automations:template:${(await clientIp()) ?? "unknown"}`,
        60,
        60_000
    );
    if (!limit.ok) return new Response(null, { status: 429 });
    const held = await templateByToken((await params).token);
    if (!held) return new Response(null, { status: 404 });
    return new Response(JSON.stringify(held, null, 2), {
        headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": 'attachment; filename="template.polaris.json"',
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            ...downloadTicketHeaders(request)
        }
    });
}

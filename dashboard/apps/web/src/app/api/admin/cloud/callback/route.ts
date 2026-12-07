/**
 * Where the Polaris Cloud approval page sends the browser back with the one-time
 * code, when the dashboard is on a public https address (`redirectableOrigin`).
 *
 * Admin-only like the card that started it, and the `state` it carries is checked
 * against the pending request before the code is exchanged. Every outcome lands
 * back on the Remote access page; the code itself never appears there.
 */

import { z } from "zod";
import { apiAdmin } from "@/lib/api-session";
import { recordAudit } from "@/lib/audit-service";
import { CloudRefusal, completeCloudLink } from "@/lib/polaris-cloud/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    code: z.string().trim().max(40).optional(),
    state: z.string().trim().max(200).optional(),
    error: z.string().trim().max(64).optional()
});

/** Back to the card without naming a host: the browser resolves it against the
 *  address it is on (see the GitHub callback for why). */
function back(outcome: "linked" | "denied" | "failed" | "unassigned"): Response {
    return new Response(null, {
        status: 303,
        headers: { location: `/admin/domains/remote-access?cloud=${outcome}#polaris-cloud` }
    });
}

export async function GET(request: Request): Promise<Response> {
    const caller = await apiAdmin();
    if (caller instanceof Response) return caller;
    const url = new URL(request.url);
    const query = querySchema.safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) return back("failed");
    if (query.data.error) return back("denied");
    if (!query.data.code || !query.data.state) return back("failed");
    try {
        await completeCloudLink(query.data.code, query.data.state);
    } catch (error) {
        if (!(error instanceof CloudRefusal)) console.error("polaris: Polaris Cloud link:", error instanceof Error ? error.message : error);
        return back(error instanceof CloudRefusal && error.code === "noAssignedName" ? "unassigned" : "failed");
    }
    await recordAudit({ actorId: caller.id, action: "cloud.link", targetType: "setting", targetId: "polaris-cloud" }).catch(() => undefined);
    return back("linked");
}

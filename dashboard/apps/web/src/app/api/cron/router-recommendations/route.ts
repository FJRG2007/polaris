/**
 * Look for new router recommendations, the same pass Polaris runs on its own
 * schedule (see `lib/cron/scheduler`), for the operator who would rather drive
 * the timing themselves.
 *
 * Disabled unless POLARIS_CRON_SECRET is set, and callers present it as a bearer
 * token (or an x-cron-key header). Node runtime for Prisma.
 */

import { authorizeCron } from "@/lib/cron/authorize";
import { runScheduledJob } from "@/lib/cron/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const refused = authorizeCron(request);
    if (refused) return refused;

    const scanned = await runScheduledJob("router-recommendations");
    // Null means another runner holds the lease: the pass is being run, just not here.
    return Response.json(scanned === null ? { skipped: "already running" } : { scanned });
}

/**
 * Ask whether a speed test is due and run it if so, the same pass Polaris runs
 * every five minutes on its own schedule (see `lib/cron/scheduler`). It stays for
 * the operator who would rather drive the timing themselves, through the same
 * job runner so both paths behave identically.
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

    const tested = await runScheduledJob("connectivity-speed");
    // Null means another runner holds the lease: a test is already in hand.
    return Response.json(tested === null ? { skipped: "already running" } : { tested });
}

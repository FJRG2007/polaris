/**
 * Take the pictures of deployed sites that are due, on demand.
 *
 * Polaris runs this on its own schedule (see `lib/cron`); the route is for an
 * operator who drives the timing from outside. Disabled unless
 * POLARIS_CRON_SECRET is set.
 */

import { authorizeCron } from "@/lib/cron/authorize";
import { runScheduledJob } from "@/lib/cron/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const refused = authorizeCron(request);
    if (refused) return refused;

    const result = await runScheduledJob("page-previews");
    return Response.json(result === null ? { skipped: "already running" } : result);
}

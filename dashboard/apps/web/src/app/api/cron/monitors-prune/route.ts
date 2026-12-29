/**
 * Runs the `monitors-prune` job now, for an operator who drives the timing themselves.
 * Polaris runs it on its own schedule (see `lib/cron/scheduler`), and holds the
 * same lease either way. Needs POLARIS_CRON_SECRET.
 */

import { authorizeCron } from "@/lib/cron/authorize";
import { runScheduledJob } from "@/lib/cron/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const refused = authorizeCron(request);
    if (refused) return refused;

    const processed = await runScheduledJob("monitors-prune");
    return Response.json(processed === null ? { skipped: "already running" } : { processed });
}

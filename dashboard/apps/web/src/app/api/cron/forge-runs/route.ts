/**
 * Fire due pipeline schedules and move forge runs along, on demand.
 *
 * Polaris runs this on its own schedule (see `lib/cron/scheduler`); the route
 * stays for an operator who would rather drive the timing themselves.
 */

import { authorizeCron } from "@/lib/cron/authorize";
import { runScheduledJob } from "@/lib/cron/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const refused = authorizeCron(request);
    if (refused) return refused;

    const result = await runScheduledJob("forge-runs");
    return Response.json(result === null ? { skipped: "already running" } : result);
}

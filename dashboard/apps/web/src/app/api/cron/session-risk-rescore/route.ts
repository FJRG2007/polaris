/**
 * Re-score the sessions still carrying a risk signal that was no evidence, on demand.
 *
 * Polaris runs this on its own schedule (see `lib/cron/scheduler`); the route
 * stays for the operator who would rather drive the timing themselves, and goes
 * through the same job runner so both paths behave identically.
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

    const done = await runScheduledJob("session-risk-rescore");
    return Response.json(done ?? { skipped: "already running" });
}

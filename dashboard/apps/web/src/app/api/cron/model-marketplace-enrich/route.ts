/**
 * Fill the model marketplace's size, context and license from the weights' own
 * files, one bounded batch per call.
 *
 * Polaris runs this itself every hour (see `lib/cron/scheduler`); the route stays
 * for an operator who would rather drive the timing from outside, like every
 * other scheduled job.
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

    const result = await runScheduledJob("model-marketplace-enrich");
    return Response.json(result === null ? { skipped: "already running" } : result);
}

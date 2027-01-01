/**
 * Delete the conversations of game matches that went without closing them, on
 * demand.
 *
 * Polaris runs this on its own schedule (see `lib/cron/scheduler`); the route
 * stays for an operator who would rather drive the timing themselves.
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

    const result = await runScheduledJob("chat-match-rooms");
    return Response.json(result === null ? { skipped: "already running" } : result);
}

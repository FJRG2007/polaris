/**
 * Announce the Polar keys that crossed 80% or 100% of a cap, on demand
 * (`lib/agents/key-budget-alerts.ts`).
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

    const result = await runScheduledJob("polar-key-budgets");
    return Response.json(result === null ? { skipped: "already running" } : result);
}

/**
 * Destroy the keys of encrypted-Drive agent grants that have run out, on demand.
 *
 * Polaris runs this on its own schedule (see `lib/cron/scheduler`); a grant
 * stops opening the moment it expires either way. The route stays for the
 * operator who would rather drive the timing, through the same job runner.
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

    const expired = await runScheduledJob("drive-e2ee-grants");
    return Response.json(expired === null ? { skipped: "already running" } : { expired });
}

/**
 * POST /api/v1/tunnels/shares/:id/heartbeat - the sharing end is still there.
 * A temporary share whose heartbeats stop is taken down by the sweep. Counted as a
 * read: it changes nothing anyone sees, and a CLI sends one every half minute.
 */

import { heartbeatFor } from "@/lib/deploy/api/shares";
import { deployRoute, respond } from "@/lib/deploy/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = deployRoute("record the heartbeat", false, async ({ caller, params, url }) =>
    respond(url, await heartbeatFor(caller, params.id ?? ""))
);

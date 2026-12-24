/**
 * GET /api/v1/tunnels/shares - the caller's port shares.
 * POST /api/v1/tunnels/shares - open one (`polaris share <port>`).
 */

import { listSharesFor, openShareFor } from "@/lib/deploy/api/shares";
import { deployRoute, readBody, respond } from "@/lib/deploy/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = deployRoute("list the shares", false, async ({ caller, url }) =>
    respond(url, { shares: await listSharesFor(caller) })
);

export const POST = deployRoute("open the share", true, async ({ caller, request, url }) =>
    respond(url, await openShareFor(caller, await readBody(request)), undefined, 201)
);

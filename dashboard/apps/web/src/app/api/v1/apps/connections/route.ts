/** GET /api/v1/apps/connections - what an app may be given, and its ids. */

import { answer } from "@/lib/agents/session-api-http";
import { appApiRoute } from "@/lib/polar/gateway/app-api-route";
import { listAppConnections } from "@/lib/polar/gateway/app-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = appApiRoute(false, async ({ principal }) =>
    answer({ connections: await listAppConnections(principal.userId) })
);

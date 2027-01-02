/**
 * GET  /api/v1/apps - this account's AI apps and what each may use.
 * POST /api/v1/apps - create one.
 */

import { answer } from "@/lib/agents/session-api-http";
import { listApps, saveApp } from "@/lib/polar/gateway/app-api";
import { appApiRoute, readAppBody } from "@/lib/polar/gateway/app-api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = appApiRoute(false, async ({ principal }) =>
    answer({ apps: await listApps(principal.userId) })
);

export const POST = appApiRoute(true, async ({ principal, request }) =>
    answer({ app: await saveApp(principal.userId, null, await readAppBody(request)) }, 201)
);

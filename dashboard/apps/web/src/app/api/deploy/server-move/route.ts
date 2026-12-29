// How a service's move to another server is going. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { serverMoveAction } from "@/app/(app)/apps/deploy/server-move-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ applicationId: z.string().uuid() }), ({ applicationId }) =>
    serverMoveAction(applicationId)
);

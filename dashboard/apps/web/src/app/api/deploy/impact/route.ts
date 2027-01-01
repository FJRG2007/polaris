// What a release changed since it went live. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { deployImpactAction } from "@/app/(app)/apps/deploy/impact-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ deploymentId: z.string().uuid() }), ({ deploymentId }) =>
    deployImpactAction(deploymentId)
);

// How a database's move to another server is going. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { databaseMoveAction } from "@/app/(app)/apps/deploy/server-move-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ databaseId: z.string().uuid() }), ({ databaseId }) =>
    databaseMoveAction(databaseId)
);

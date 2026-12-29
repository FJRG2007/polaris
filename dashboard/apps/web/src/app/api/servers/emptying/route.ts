// how emptying a server is going. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { emptyingAction } from "@/app/(app)/apps/servers/emptying-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({ server: z.string().trim().min(1).max(200) }),
    ({ server }) => emptyingAction(server)
);

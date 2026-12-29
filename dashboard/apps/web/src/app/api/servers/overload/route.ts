// how a server's overload guard is doing. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { overloadAction } from "@/app/(app)/apps/servers/overload-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({ server: z.string().trim().min(1).max(200) }),
    ({ server }) => overloadAction(server)
);

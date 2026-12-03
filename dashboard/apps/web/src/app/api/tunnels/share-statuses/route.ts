// The live state of each listed port share, asked again while the page is open. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { listParam, pollRoute } from "@/lib/poll-route";
import { shareStatusesAction } from "@/app/(app)/apps/tunnels/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({ ids: listParam.pipe(z.array(z.string().uuid()).min(1).max(200)) }),
    ({ ids }) => shareStatusesAction({ ids })
);

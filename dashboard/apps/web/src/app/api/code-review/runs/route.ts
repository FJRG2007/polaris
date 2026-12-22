// One page of code review's runs. A route, not an action: it is asked again on a
// timer while a run is going (see lib/poll-route).
import { z } from "zod";
import { jsonParam, pollRoute } from "@/lib/poll-route";
import { listReviewRunsAction } from "@/app/(app)/polar/settings/code-review/agent-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ input: jsonParam }), ({ input }) =>
    listReviewRunsAction(input)
);

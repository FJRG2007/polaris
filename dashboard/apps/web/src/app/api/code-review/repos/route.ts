// One page of a code host's repositories for the Code review page. A route, not
// an action: it is asked as somebody types (see lib/poll-route).
import { z } from "zod";
import { jsonParam, pollRoute } from "@/lib/poll-route";
import { listCodeReviewReposAction } from "@/app/(app)/polar/settings/code-review/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ input: jsonParam }), ({ input }) =>
    listCodeReviewReposAction(input)
);

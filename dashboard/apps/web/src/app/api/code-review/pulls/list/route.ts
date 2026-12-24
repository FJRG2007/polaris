// A page of the Pull requests page's list. A route, not an action: a tab older
// than the server still has to page through it (see lib/poll-route).
import { z } from "zod";
import { jsonParam, pollRoute } from "@/lib/poll-route";
import { pullsQuerySchema } from "@/lib/code-review/pull-requests";
import { listReviewPullsAction } from "@/app/(app)/polar/code-review/pulls/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ q: jsonParam.pipe(pullsQuerySchema) }), ({ q }) =>
    listReviewPullsAction(q)
);

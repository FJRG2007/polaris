// Where the listed pull requests' reviews stand, for the Pull requests page. A
// route, not an action: it is asked on a timer (see lib/poll-route).
import { z } from "zod";
import { listParam, pollRoute } from "@/lib/poll-route";
import { statesQuerySchema } from "@/lib/code-review/pull-requests";
import { reviewStatesAction } from "@/app/(app)/polar/code-review/pulls/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
    pulls: listParam
        .transform((asked) => ({
            pulls: asked.map((pull) => {
                const [repoId, number] = pull.split(".");
                return { repoId, number: Number(number) };
            })
        }))
        .pipe(statesQuerySchema)
});

export const GET = pollRoute(query, ({ pulls }) => reviewStatesAction(pulls));

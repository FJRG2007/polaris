// Where the listed pull requests' reviews stand, for the Pull requests page, and
// what its buttons do. Routes, not actions: the first is asked on a timer, and a
// press has to work in a tab older than the server (see lib/poll-route).
import { z } from "zod";
import { actionRoute, listParam, pollRoute } from "@/lib/poll-route";
import { statesQuerySchema } from "@/lib/code-review/pull-requests";
import {
    pausePullAction,
    resolveThreadsAction,
    reviewPullAction,
    reviewStatesAction
} from "@/app/(app)/polar/code-review/pulls/actions";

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

// Each action validates its own input again; this only picks which one.
const press = z
    .object({ action: z.enum(["review", "pause", "resolve"]), input: z.unknown() })
    .strict();

export const POST = actionRoute(press, ({ action, input }) =>
    action === "review"
        ? reviewPullAction(input)
        : action === "pause"
          ? pausePullAction(input)
          : resolveThreadsAction(input)
);

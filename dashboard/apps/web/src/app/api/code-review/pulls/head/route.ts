// The head commit of one listed pull request, asked when its review finishes.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { pullHeadAction } from "@/app/(app)/polar/code-review/pulls/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({ repoId: z.string().uuid(), number: z.coerce.number().int().positive() }),
    (input) => pullHeadAction(input)
);

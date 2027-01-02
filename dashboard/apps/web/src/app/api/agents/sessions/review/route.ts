/**
 * What is done from a diff: notes on its lines sent to the agent, or a file put
 * back as the session's branch started. Each action checks the person and the
 * input itself.
 */

import { z } from "zod";
import { actionRoute } from "@/lib/poll-route";
import { revertSessionChangeAction, sendReviewCommentsAction } from "@/components/agents/sessions/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(
    z.object({ op: z.enum(["send", "revert"]), input: z.unknown() }),
    ({ op, input }) => (op === "send" ? sendReviewCommentsAction(input) : revertSessionChangeAction(input)),
    { maxBody: 512 * 1024 }
);

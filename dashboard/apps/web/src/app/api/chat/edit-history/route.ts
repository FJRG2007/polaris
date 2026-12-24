// a message's edit history. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { editHistoryAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({
        messageId: z.string().trim().min(1).max(200),
        proof: z.string().max(200).optional(),
        // Shape only here; the action reads it with the history's own schema.
        cursor: z.string().max(80).optional()
    }),
    ({ messageId, proof, cursor }) => editHistoryAction(messageId, proof ?? null, cursor ?? null)
);

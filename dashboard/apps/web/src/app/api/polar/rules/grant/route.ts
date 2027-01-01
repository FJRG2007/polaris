// "Send anyway" on a rule's question, pressed in a chat that may be older than
// the server. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { actionRoute } from "@/lib/poll-route";
import { grantRuleAskAction } from "@/app/(app)/polar/settings/rules-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(z.object({ ask: z.string().regex(/^[0-9a-f]{64}$/) }), ({ ask }) =>
    grantRuleAskAction(ask)
);

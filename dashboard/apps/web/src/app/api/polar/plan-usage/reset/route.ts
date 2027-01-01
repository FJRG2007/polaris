// Spending a Codex reset, from the usage shown beside a chat that may be older
// than the server. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { actionRoute } from "@/lib/poll-route";
import { redeemCodexResetAction } from "@/app/(app)/polar/settings/usage/plan-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(
    z.object({ accountId: z.string().uuid(), key: z.string().uuid() }),
    redeemCodexResetAction
);

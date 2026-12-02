// "Somebody is typing", sent every few seconds while they type. A route, not an
// action: a tab's server actions run one at a time, so the next press - a send,
// a switch to another conversation - waited behind the last of these.
import { z } from "zod";
import { actionRoute } from "@/lib/poll-route";
import { typingAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The activity is read by the action (`chatActivitySchema`), which turns
// anything it does not know into plain typing.
export const POST = actionRoute(
    z.object({ channelId: z.string().trim().uuid(), activity: z.unknown().optional() }),
    ({ channelId, activity }) => typingAction(channelId, activity)
);

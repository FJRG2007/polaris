// Messages on screen read again because a frame said they changed in place. A
// route, not an action, for the same reason as channel-list; a POST so the
// unlock proof travels in the body, never in an address that gets logged.
import { actionRoute } from "@/lib/poll-route";
import { rereadSchema } from "@/lib/chat/reread-limit";
import { rereadAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(rereadSchema, (input) => rereadAction(input));

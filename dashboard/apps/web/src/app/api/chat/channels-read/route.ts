// A conversation caught up as the reader leaves it, sent at the moment they
// press the next one. A route, not an action: as an action it went first in the
// tab's queue, and everything the next conversation asked waited behind it.
import * as core from "@polaris/core";
import { actionRoute } from "@/lib/poll-route";
import { markChannelsReadAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(core.chatMarkChannelsReadSchema, (input) => markChannelsReadAction(input));

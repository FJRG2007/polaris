// The ticks under the reader's own messages, asked for after a run of read and
// delivery frames. A route, not an action, for the same reason as
// channel-list; a POST because a screen's worth of ids outgrows an address.
import * as core from "@polaris/core";
import { actionRoute } from "@/lib/poll-route";
import { receiptsAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(core.chatReceiptsSchema, (input) => receiptsAction(input));

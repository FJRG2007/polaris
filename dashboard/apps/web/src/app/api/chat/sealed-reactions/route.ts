// A page of a sealed conversation's reaction sets, read again whenever its rows
// change. A route, not an action, for the same reason as channel-list.
import { actionRoute } from "@/lib/poll-route";
import { readReactionsSchema } from "@/lib/chat/sealed-reactions";
import { sealedReactionsAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(readReactionsSchema, (input) => sealedReactionsAction(input));

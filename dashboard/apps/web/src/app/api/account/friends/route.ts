// a page of the account's friends. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { jsonParam, pollRoute } from "@/lib/poll-route";
import { FRIEND_QUERY_MAX } from "@/lib/friends-service";
import { loadFriendsAction } from "@/app/(app)/account/privacy/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({ after: jsonParam, q: z.string().trim().max(FRIEND_QUERY_MAX).optional() }),
    ({ after, q }) => (q ? loadFriendsAction(after, q) : loadFriendsAction(after))
);

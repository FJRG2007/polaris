// The conversations alone, read again after a burst of stream frames. A route,
// not an action: a tab's server actions run one at a time, so this read - asked
// for after nearly every frame - held up whatever the reader pressed next, and
// a press waited behind it. See lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { listChannelsAction } from "@/app/(app)/chat/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({}), () => listChannelsAction());

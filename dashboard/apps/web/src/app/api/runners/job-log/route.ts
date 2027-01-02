// The end of a finished job's log. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { jobQuery, readLog } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(jobQuery, (input) => readLog(input), { sameOrigin: true });

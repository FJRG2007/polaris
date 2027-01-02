// The next piece of a running job's log, from the runner that has it.
import { pollRoute } from "@/lib/poll-route";
import { liveQuery, readLiveLog } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(liveQuery, (input) => readLiveLog(input), { sameOrigin: true });

// One run with its jobs and their graph. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { runQuery, readRun } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(runQuery, (input) => readRun(input), { sameOrigin: true });

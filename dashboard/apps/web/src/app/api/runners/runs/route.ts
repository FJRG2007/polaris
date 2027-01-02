// A page of a repository's workflow runs. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { runsQuery, readRuns } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(runsQuery, (input) => readRuns(input), { sameOrigin: true });

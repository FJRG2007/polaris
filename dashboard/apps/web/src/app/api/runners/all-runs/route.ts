// A page of every served repository's runs. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { allRunsQuery, readAllRuns } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(allRunsQuery, (input) => readAllRuns(input), { sameOrigin: true });

// What a repository's busy runners are on. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { readRunning, repoQuery } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(repoQuery, (input) => readRunning(input), { sameOrigin: true });

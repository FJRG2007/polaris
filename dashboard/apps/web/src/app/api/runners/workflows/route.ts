// A repository's workflows. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { repoQuery, readWorkflows } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(repoQuery, (input) => readWorkflows(input), { sameOrigin: true });

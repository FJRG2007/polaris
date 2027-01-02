// The jobs of one workflow file. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { graphQuery, readWorkflowGraph } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(graphQuery, (input) => readWorkflowGraph(input), { sameOrigin: true });

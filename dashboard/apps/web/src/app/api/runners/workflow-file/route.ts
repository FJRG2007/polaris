// A workflow's file. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { graphQuery, readWorkflowFile } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(graphQuery, (input) => readWorkflowFile(input), { sameOrigin: true });

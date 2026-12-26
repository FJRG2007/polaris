// A page of the run history. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { runPageQuerySchema } from "@/lib/automations/run-query";
import { listRunsAction } from "@/app/(app)/automations/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(runPageQuerySchema, (query) => listRunsAction(query));

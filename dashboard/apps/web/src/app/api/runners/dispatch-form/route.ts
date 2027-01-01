// A workflow's form. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { dispatchQuery, readDispatchForm } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(dispatchQuery, (input) => readDispatchForm(input), { sameOrigin: true });

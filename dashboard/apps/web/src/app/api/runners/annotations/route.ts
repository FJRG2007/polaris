// A run's annotations. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { jobQuery, readAnnotations } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(jobQuery, (input) => readAnnotations(input), { sameOrigin: true });

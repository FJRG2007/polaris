// A repository's figures over a period. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { insightQuery, readInsight } from "@/app/(app)/apps/runners/insight-reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(insightQuery, (input) => readInsight(input), { sameOrigin: true });

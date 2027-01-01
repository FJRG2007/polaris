// A run's artifacts. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { runQuery, readArtifacts } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(runQuery, (input) => readArtifacts(input), { sameOrigin: true });

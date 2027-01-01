// Whether a repository's write buttons are on. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { repoQuery, readAccess } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(repoQuery, (input) => readAccess(input), { sameOrigin: true });

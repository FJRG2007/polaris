// A repository's Actions caches. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { cachesQuery, readCaches } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(cachesQuery, (input) => readCaches(input), { sameOrigin: true });

// One test's past results. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { testHistoryQuery, readOneTest } from "@/app/(app)/apps/runners/insight-reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(testHistoryQuery, (input) => readOneTest(input), { sameOrigin: true });

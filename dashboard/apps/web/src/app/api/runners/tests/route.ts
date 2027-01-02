// The test results of a repository's runs. A route, not an action: see lib/poll-route.
import { pollRoute } from "@/lib/poll-route";
import { testsQuery, readRunTests } from "@/app/(app)/apps/runners/insight-reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(testsQuery, (input) => readRunTests(input), { sameOrigin: true });

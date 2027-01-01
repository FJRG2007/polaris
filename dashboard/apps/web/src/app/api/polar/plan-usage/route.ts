// The person's plan usage, asked again while it is on screen. A route, not an
// action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { loadPlanUsageAction } from "@/app/(app)/polar/settings/usage/plan-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({ refresh: z.enum(["0", "1"]).default("0") }),
    ({ refresh }) => loadPlanUsageAction({ refresh: refresh === "1" })
);

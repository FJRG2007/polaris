// GET /api/v1/watch/usage - what is left on the person's own plans.
import { wristUsage } from "@/lib/polar/wrist/service";
import { wristRead, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = wristRoute(null, async (wrist, request) => wristRead(request, await wristUsage(wrist.userId)));

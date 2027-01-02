// GET /api/v1/watch/home - the agents on the wrist, the ones waiting first.
import { wristHome } from "@/lib/polar/wrist/service";
import { wristRead, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = wristRoute("agents.read", async (wrist, request) =>
    wristRead(request, await wristHome(wrist.userId))
);

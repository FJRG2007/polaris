// POST /api/v1/watch/agents/{id}/stop - what Stop on the screen does.
import { wristStop } from "@/lib/polar/wrist/service";
import { wristAnswer, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute("agents.manage", async (wrist, _request, params) =>
    wristAnswer(await wristStop(wrist.userId, params.id ?? ""))
);

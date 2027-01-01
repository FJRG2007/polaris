// POST /api/v1/watch/agents/{id}/decision - Allow, Deny or an option picked.
import { decisionBody } from "@/lib/polar/wrist/shapes";
import { wristDecide } from "@/lib/polar/wrist/service";
import { wristAnswer, wristBody, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute("agents.manage", async (wrist, request, params) =>
    wristAnswer(await wristDecide(wrist.userId, params.id ?? "", await wristBody(request, decisionBody)))
);

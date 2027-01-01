// GET /api/v1/watch/agents/{id} - one agent: what it does, its last answer, its question.
import { wristAgent } from "@/lib/polar/wrist/service";
import { wristRead, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = wristRoute("agents.read", async (wrist, request, params) =>
    wristRead(request, await wristAgent(wrist.userId, params.id ?? ""))
);

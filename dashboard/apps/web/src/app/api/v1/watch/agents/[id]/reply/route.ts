// POST /api/v1/watch/agents/{id}/reply - what was said to an agent.
import { replyBody } from "@/lib/polar/wrist/shapes";
import { wristReply } from "@/lib/polar/wrist/service";
import { wristAnswer, wristBody, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute("agents.manage", async (wrist, request, params) => {
    const { text } = await wristBody(request, replyBody);
    return wristAnswer(await wristReply(wrist.userId, params.id ?? "", text));
});

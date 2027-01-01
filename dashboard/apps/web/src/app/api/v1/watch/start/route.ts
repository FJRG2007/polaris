// POST /api/v1/watch/start - a new task, spoken, in a recent project.
import { startBody } from "@/lib/polar/wrist/shapes";
import { wristStart } from "@/lib/polar/wrist/service";
import { wristAnswer, wristBody, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute("agents.manage", async (wrist, request) => {
    const { project, text } = await wristBody(request, startBody);
    return wristAnswer(await wristStart(wrist.userId, project, text), 201);
});

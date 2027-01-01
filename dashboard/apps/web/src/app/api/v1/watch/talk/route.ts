// POST /api/v1/watch/talk - one turn with Polar, answered as text while it is written.
import { talkBody } from "@/lib/polar/wrist/shapes";
import { wristTalk } from "@/lib/polar/wrist/talk";
import { wristBody, wristRoute } from "@/lib/polar/wrist/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute(null, async (wrist, request) =>
    wristTalk(wrist.userId, (await wristBody(request, talkBody)).turns, request.signal)
);

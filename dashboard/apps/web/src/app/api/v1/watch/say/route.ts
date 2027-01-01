// POST /api/v1/watch/say - one sentence, as audio. The same speech as a voice call.
import { wristRoute } from "@/lib/polar/wrist/auth";
import { speakSentence } from "@/lib/polar/voice-io";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute(null, async (wrist, request) => speakSentence(wrist.userId, request));

// POST /api/v1/watch/hear - a recording, as text. The same transcription as the chat mic.
import { wristRoute } from "@/lib/polar/wrist/auth";
import { transcribeRecording } from "@/lib/polar/voice-io";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = wristRoute(null, async (wrist, request) => transcribeRecording(wrist.userId, request));

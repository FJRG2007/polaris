/** OpenAI transcription, multipart, on Polar's keys (`lib/polar/compat/audio.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createTranscription } from "@/lib/polar/compat/audio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createTranscription);

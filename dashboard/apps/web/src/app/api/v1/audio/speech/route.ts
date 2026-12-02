/** OpenAI text to speech on Polar's keys (`lib/polar/compat/audio.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createSpeech } from "@/lib/polar/compat/audio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createSpeech);

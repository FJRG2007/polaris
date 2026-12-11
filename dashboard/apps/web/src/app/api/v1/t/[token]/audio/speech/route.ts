/** OpenAI text to speech on Polar's keys, authenticated by the URL token in the path (`lib/polar/compat/auth.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createSpeech } from "@/lib/polar/compat/audio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createSpeech);

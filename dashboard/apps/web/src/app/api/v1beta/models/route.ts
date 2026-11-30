/** Gemini model listing (`lib/polar/compat/gemini.ts`). */

import { listGeminiModels } from "@/lib/polar/compat/gemini";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(listGeminiModels);

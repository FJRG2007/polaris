/** OpenAI legacy text completions, mapped onto a chat call (`lib/polar/compat/completions.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createCompletion } from "@/lib/polar/compat/completions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createCompletion);

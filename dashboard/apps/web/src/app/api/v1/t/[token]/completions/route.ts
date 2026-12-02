/** OpenAI legacy text completions, mapped onto a chat call, authenticated by the URL token in the path (`lib/polar/compat/auth.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createCompletion } from "@/lib/polar/compat/completions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createCompletion);

/** OpenAI Chat Completions, authenticated by the URL token in the path (`lib/polar/compat/auth.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createChatCompletion } from "@/lib/polar/compat/chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createChatCompletion);

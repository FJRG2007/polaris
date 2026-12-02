/** Ollama's `/api/show` (`lib/polar/compat/ollama.ts`). */

import { showModel } from "@/lib/polar/compat/ollama";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(showModel);

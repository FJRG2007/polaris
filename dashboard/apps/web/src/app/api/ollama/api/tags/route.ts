/** Ollama's `/api/tags` (`lib/polar/compat/ollama.ts`). */

import { listTags } from "@/lib/polar/compat/ollama";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(listTags);

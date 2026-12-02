/** Ollama's `/api/version` with the URL token in the path (`lib/polar/compat/ollama.ts`). */

import { version } from "@/lib/polar/compat/ollama";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(version);

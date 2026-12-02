/** Ollama's `/api/embeddings` with the URL token in the path (`lib/polar/compat/ollama.ts`). */

import { embeddings } from "@/lib/polar/compat/ollama";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(embeddings);

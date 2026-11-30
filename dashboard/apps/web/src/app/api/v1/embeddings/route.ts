/** OpenAI embeddings, from one embedding family (`lib/polar/compat/embeddings.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createEmbeddings } from "@/lib/polar/compat/embeddings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createEmbeddings);

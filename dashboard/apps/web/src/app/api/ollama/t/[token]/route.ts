/** Ollama's liveness answer (`lib/polar/compat/ollama.ts`). */

import { root } from "@/lib/polar/compat/ollama";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(root);
export const HEAD = withKeyUsage(root);

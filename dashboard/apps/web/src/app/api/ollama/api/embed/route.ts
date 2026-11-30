/** Ollama's `/api/embed` (`lib/polar/compat/ollama.ts`). */

import { embed } from "@/lib/polar/compat/ollama";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(embed);

/** Anthropic Messages, authenticated by the URL token in the path (`lib/polar/compat/auth.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createMessage } from "@/lib/polar/compat/messages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createMessage);

/** The caller's gateway spend this month, authenticated by the URL token in the path (`lib/polar/compat/auth.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { readUsage } from "@/lib/polar/compat/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(readUsage);

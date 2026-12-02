/** The caller's gateway spend this month (`lib/polar/compat/usage.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { readUsage } from "@/lib/polar/compat/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(readUsage);

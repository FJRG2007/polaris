/** The models this token can address, authenticated by the URL token in the path (`lib/polar/compat/auth.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { listModels } from "@/lib/polar/compat/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(listModels);

/**
 * Whether Polaris's own traffic is on somebody's list. Apart from `reader.ts`, which
 * needs a signed-in browser: a tool asks this for the person whose key it holds.
 */

import { scopeFor } from "@polaris/auth";
import { grantedSubjects } from "@/lib/access/grants";
import { holdsPolarisSite } from "@/lib/analytics-service";

/** Whether Polaris's own traffic is on this reader's list. */
export async function seesPolarisSite(userId: string, isOperator: boolean): Promise<boolean> {
    const limit = await scopeFor(userId, "analytics");
    if (limit) return limit.has("polaris");
    if (isOperator) return true;
    return holdsPolarisSite(new Set((await grantedSubjects(userId, "analytics.site")).keys()));
}

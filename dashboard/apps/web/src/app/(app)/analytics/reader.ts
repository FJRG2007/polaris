/**
 * Who gets into Analytics, kept out of the action module so it is not itself
 * an action a browser could call.
 */

import { scopeFor } from "@polaris/auth";
import { grantedSubjects } from "@/lib/access/grants";
import { holdsPolarisSite } from "@/lib/analytics-service";
import {
    requirePermission,
    requireUser,
    sessionCan,
    userHasManage,
    type SessionUser
} from "@/lib/session";

/**
 * Who may read Analytics: whoever runs services, or somebody a service's site
 * was shared with, who reads only those. Somebody limited to some sites reads
 * those, whatever else they hold. Anybody else is turned away as before.
 */
export async function requireAnalyticsReader(): Promise<{
    user: SessionUser;
    /** What a reader who does not run services was given; null for one who does. */
    lent: ReadonlySet<string> | null;
}> {
    const user = await requireUser();
    const limit = await scopeFor(user.id, "analytics");
    if (limit) {
        if (limit.size === 0) await requirePermission("deploy.manage");
        const prefix = "application:";
        const services = [...limit.keys()].filter((key) => key.startsWith(prefix));
        return { user, lent: new Set(services.map((key) => key.slice(prefix.length))) };
    }
    if (await sessionCan(user, "deploy.manage")) return { user, lent: null };
    const held = await grantedSubjects(user.id, "analytics.site");
    if (held.size === 0) await requirePermission("deploy.manage");
    return { user, lent: new Set(held.keys()) };
}

/** Whether this reader runs Analytics for the whole instance: an operator nobody
 *  limited to some sites. */
export async function operatesAnalytics(user: SessionUser): Promise<boolean> {
    return (
        (await userHasManage(user, "system.manage")) &&
        (await scopeFor(user.id, "analytics")) === null
    );
}

/** Whether Polaris's own traffic is on this reader's list. */
export async function seesPolarisSite(userId: string, isOperator: boolean): Promise<boolean> {
    const limit = await scopeFor(userId, "analytics");
    if (limit) return limit.has("polaris");
    if (isOperator) return true;
    return holdsPolarisSite(new Set((await grantedSubjects(userId, "analytics.site")).keys()));
}

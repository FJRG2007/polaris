/**
 * How much of each of core's quotas an account is using, for the screen that
 * sets them. An installable app counts its own inside `withRoom`; where it is
 * not listed here the screen shows the quota without a usage.
 */

import { prisma } from "@polaris/db";
import type { LimitCheck, LimitDb } from "@/lib/limits/room";
import { madeBy, switchedOnBy } from "@/lib/automations/quota";
import { activeSites, heldSites } from "@/lib/analytics-service";

const CORE_CHECKS: readonly ((userId: string) => LimitCheck)[] = [
    (userId) => ({ limit: "analytics.sites", used: (db) => heldSites(db, userId) }),
    (userId) => ({ limit: "analytics.activeSites", used: (db) => activeSites(db, userId) }),
    (userId) => ({
        limit: "deploy.projects",
        used: (db) => db.project.count({ where: { ownerId: userId } })
    }),
    madeBy,
    switchedOnBy
];

export async function limitUsage(userId: string): Promise<ReadonlyMap<string, number>> {
    const db = prisma as unknown as LimitDb;
    return new Map(
        await Promise.all(
            CORE_CHECKS.map(async (make) => {
                const check = make(userId);
                return [check.limit, await check.used(db)] as const;
            })
        )
    );
}

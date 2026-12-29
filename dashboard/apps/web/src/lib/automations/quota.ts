/**
 * What an account's automation quotas count: those it made, and of those the
 * ones switched on.
 */

import type { LimitCheck } from "@/lib/limits/room";

export function madeBy(userId: string): LimitCheck {
    return {
        limit: "automations.automations",
        used: (db) => db.automation.count({ where: { createdById: userId } })
    };
}

export function switchedOnBy(userId: string): LimitCheck {
    return {
        limit: "automations.activeAutomations",
        used: (db) => db.automation.count({ where: { createdById: userId, enabled: true } })
    };
}

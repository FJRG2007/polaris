/**
 * The house rules one account saved as its own, one row a game in the settings
 * store, so saving one game never overwrites another. Read through the schema.
 */

import { prisma } from "@polaris/db";
import type { PartyKind } from "./party/schema";
import { sanitizeRules } from "./party/house-rules";
import type { HouseRules } from "./party/rules/options";

/** The `app-account:` prefix is what deleting an account removes. */
export const RULES_SETTING_SCOPE = "app-account:arcade-rules";

const keyFor = (userId: string, kind: PartyKind) => `${RULES_SETTING_SCOPE}:${userId}:${kind}`;

export async function loadSavedRules(userId: string, kind: PartyKind): Promise<HouseRules> {
    const row = await prisma.setting.findUnique({
        where: { key: keyFor(userId, kind) },
        select: { value: true }
    });
    try {
        return sanitizeRules(kind, JSON.parse(row?.value ?? "null"));
    } catch {
        // An unreadable row is the standard rules
        return sanitizeRules(kind, null);
    }
}

export async function saveRules(userId: string, kind: PartyKind, rules: HouseRules): Promise<void> {
    const key = keyFor(userId, kind);
    const value = JSON.stringify(rules);
    await prisma.setting.upsert({
        where: { key },
        create: { key, value, scope: RULES_SETTING_SCOPE, userId },
        update: { value }
    });
}

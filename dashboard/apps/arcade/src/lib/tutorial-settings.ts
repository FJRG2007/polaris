/**
 * Which game tutorials an account has been offered, one row a game in the
 * settings store, so marking one never overwrites another.
 */

import { prisma } from "@polaris/db";
import type { PartyKind } from "./party/schema";

/** The `app-account:` prefix is what deleting an account removes. */
export const TUTORIAL_SETTING_SCOPE = "app-account:arcade-tutorials";

const keyFor = (userId: string, kind: PartyKind) => `${TUTORIAL_SETTING_SCOPE}:${userId}:${kind}`;

export async function tutorialSeen(userId: string, kind: PartyKind): Promise<boolean> {
    const row = await prisma.setting.findUnique({
        where: { key: keyFor(userId, kind) },
        select: { key: true }
    });
    return row !== null;
}

export async function markTutorialSeen(userId: string, kind: PartyKind): Promise<void> {
    const key = keyFor(userId, kind);
    await prisma.setting.upsert({
        where: { key },
        create: { key, value: "1", scope: TUTORIAL_SETTING_SCOPE, userId },
        update: {}
    });
}

/** One account's outfit and glider, kept in the settings store under its own scope. */

import { prisma } from "@polaris/db";
import { readLook, type Look } from "./catalog";

/** The `app-account:` prefix is what deleting an account removes, without the
 *  dashboard having to know this app. */
export const LOOK_SETTING_SCOPE = "app-account:arcade-look";

const keyFor = (userId: string) => `${LOOK_SETTING_SCOPE}:${userId}`;

export async function loadLook(userId: string): Promise<Look> {
    const row = await prisma.setting.findUnique({
        where: { key: keyFor(userId) },
        select: { value: true }
    });
    try {
        return readLook(JSON.parse(row?.value ?? "null"));
    } catch {
        // An unreadable row is the default look
        return readLook(null);
    }
}

export async function saveLook(userId: string, look: Look): Promise<void> {
    const key = keyFor(userId);
    const value = JSON.stringify(look);
    await prisma.setting.upsert({
        where: { key },
        create: { key, value, scope: LOOK_SETTING_SCOPE, userId },
        update: { value }
    });
}

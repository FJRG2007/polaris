/**
 * One account's controller remapping for Games, kept as one JSON document in the
 * settings store under its own scope. Read through the schema, so a row written
 * by another version can never break the screen.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";

export const CONTROLLER_SETTING_SCOPE = "arcade-controller-setting";

const buttonIndex = z.number().int().min(0).max(16);
const remap = z.record(z.string().regex(/^(?:\d|1[0-6])$/), buttonIndex);

export const controllerSettingsSchema = z
    .object({
        families: z
            .object({
                xbox: remap,
                playstation: remap,
                nintendo: remap,
                joycon: remap,
                generic: remap
            })
            .partial()
            .strict()
    })
    .strict();

export type StoredControllerSettings = z.infer<typeof controllerSettingsSchema>;

const keyFor = (userId: string) => `${CONTROLLER_SETTING_SCOPE}:${userId}`;

export async function loadControllerSettings(userId: string): Promise<StoredControllerSettings> {
    const row = await prisma.setting.findUnique({
        where: { key: keyFor(userId) },
        select: { value: true }
    });
    try {
        const parsed = controllerSettingsSchema.safeParse(JSON.parse(row?.value ?? "null"));
        if (parsed.success) return parsed.data;
    } catch {
        // An unreadable row is the default mapping
    }
    return { families: {} };
}

export async function saveControllerSettings(
    userId: string,
    settings: StoredControllerSettings
): Promise<void> {
    const key = keyFor(userId);
    const value = JSON.stringify(settings);
    await prisma.setting.upsert({
        where: { key },
        create: { key, value, scope: CONTROLLER_SETTING_SCOPE, userId },
        update: { value }
    });
}

/** Part of deleting the account. */
export async function forgetControllerSettings(userId: string): Promise<void> {
    await prisma.setting.deleteMany({ where: { scope: CONTROLLER_SETTING_SCOPE, userId } });
}

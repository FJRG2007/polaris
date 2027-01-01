/**
 * The person's voice settings, one JSON value on their Polar preferences. A
 * value that no longer reads as settings is the default.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import {
    patchVoiceSettings,
    voiceSettingsSchema,
    type VoiceSettings,
    type VoiceSettingsPatch
} from "@/lib/polar/voice-models";

/** `PolarPreference.voice`, typed here alone so the store builds against a
 *  client generated before the column. */
const table = () =>
    prisma.polarPreference as unknown as {
        findUnique(args: {
            where: { userId: string };
            select: { voice: true };
        }): Promise<{ voice?: unknown } | null>;
        upsert(args: {
            where: { userId: string };
            create: { userId: string; voice: VoiceSettings };
            update: { voice: VoiceSettings };
            select: { userId: true };
        }): Promise<unknown>;
    };

export async function polarVoiceSettings(userId: string): Promise<VoiceSettings> {
    const row = await table().findUnique({ where: { userId }, select: { voice: true } });
    return voiceSettingsSchema.parse(row?.voice && typeof row.voice === "object" ? row.voice : {});
}

export async function setPolarVoiceSettings(
    userId: string,
    patch: VoiceSettingsPatch
): Promise<VoiceSettings> {
    const next = patchVoiceSettings(await polarVoiceSettings(userId), patch);
    await table().upsert({
        where: { userId },
        create: { userId, voice: next },
        update: { voice: next },
        select: { userId: true }
    });
    return next;
}

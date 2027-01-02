/**
 * The stored half of `computer-settings.ts`.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import { readComputerSettings, type ComputerSettings } from "@/lib/polar/computer-settings";

export async function computerSettingsOf(userId: string): Promise<ComputerSettings> {
    const row = await prisma.polarPreference.findUnique({ where: { userId }, select: { computerUse: true } });
    return readComputerSettings(row?.computerUse);
}

export async function saveComputerSettings(userId: string, patch: Partial<ComputerSettings>): Promise<ComputerSettings> {
    const next = { ...(await computerSettingsOf(userId)), ...patch };
    const computerUse = next as unknown as Prisma.InputJsonValue;
    await prisma.polarPreference.upsert({ where: { userId }, create: { userId, computerUse }, update: { computerUse } });
    return next;
}

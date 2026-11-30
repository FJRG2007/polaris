/**
 * A person's model-quality settings, read and written. Server-only.
 *
 * A missing row, or one that no longer reads (a preset of an older shape),
 * is every default (`DEFAULT_QUALITY_SETTINGS`): Fusion still works, picking
 * its own panel, and nothing is compressed.
 */

import { prisma } from "@polaris/db";
import { DEFAULT_QUALITY_SETTINGS, fusionPresetSchema, qualitySettingsSchema, type QualitySettings } from "@/lib/polar/quality/settings-shared";
import { COMPRESS_MODES, type CompressMode } from "@/lib/polar/quality/compress";

function modeOf(value: unknown): CompressMode {
    return (COMPRESS_MODES as readonly unknown[]).includes(value) ? (value as CompressMode) : "off";
}

/** The settings as stored, each preset that still reads kept. */
export async function qualitySettings(userId: string): Promise<QualitySettings> {
    try {
        const row = await prisma.polarQualitySettings.findUnique({ where: { ownerId: userId } });
        if (!row) return DEFAULT_QUALITY_SETTINGS;
        const presets = Array.isArray(row.fusionPresets)
            ? row.fusionPresets.flatMap((entry) => {
                  const parsed = fusionPresetSchema.safeParse(entry);
                  return parsed.success ? [parsed.data] : [];
              })
            : [];
        const defaultPreset =
            row.fusionDefault && presets.some((preset) => preset.name === row.fusionDefault) ? row.fusionDefault : null;
        return { compressChat: modeOf(row.compressChat), compressApi: modeOf(row.compressApi), presets, defaultPreset };
    } catch (error) {
        console.error("polar: could not read the quality settings", error instanceof Error ? error.message : error);
        return DEFAULT_QUALITY_SETTINGS;
    }
}

/** Saves the settings, or says they do not read. */
export async function saveQualitySettings(
    userId: string,
    input: unknown
): Promise<QualitySettings | { problem: "invalid" }> {
    const parsed = qualitySettingsSchema.safeParse(input);
    if (!parsed.success) return { problem: "invalid" };
    const value = parsed.data;
    const data = {
        compressChat: value.compressChat,
        compressApi: value.compressApi,
        fusionPresets: value.presets,
        fusionDefault: value.defaultPreset
    };
    await prisma.polarQualitySettings.upsert({
        where: { ownerId: userId },
        create: { ownerId: userId, ...data },
        update: data
    });
    return value;
}

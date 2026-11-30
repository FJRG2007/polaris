/**
 * The shape of a person's model-quality settings (prompt compression and
 * Fusion panels) and of the `fusion` field a compatible-API request may
 * carry. Every field has its default here, so a person who never opened the
 * section gets working Fusion and no compression.
 *
 * Pure and safe in the browser.
 */

import { z } from "zod";
import { COMPRESS_MODES, type CompressMode } from "@/lib/polar/quality/compress";
import { FUSION_PANEL_LEAST, FUSION_PANEL_MOST, FUSION_STRATEGIES, type FusionStrategy } from "@/lib/polar/quality/fusion";

/** The provider slug the Fusion models are listed under in the picker. */
export const FUSION_PROVIDER = "fusion";
/** The bare Fusion model id. */
export const FUSION_MODEL = "fusion";
/** Most named panels one person keeps. */
export const FUSION_PRESETS_MOST = 10;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const fusionMemberSchema = z.object({
    provider: z.string().trim().min(1).max(64),
    model: z.string().trim().min(1).max(200)
});
export type FusionMemberRef = z.infer<typeof fusionMemberSchema>;

export const fusionPresetSchema = z.object({
    name: z.string().regex(NAME),
    panel: z.array(fusionMemberSchema).min(FUSION_PANEL_LEAST).max(FUSION_PANEL_MOST),
    /** Null: Polar picks the judge (Automatic, reasoning). */
    judge: fusionMemberSchema.nullable(),
    strategy: z.enum(FUSION_STRATEGIES)
});
export type FusionPreset = z.infer<typeof fusionPresetSchema>;

export const qualitySettingsSchema = z
    .object({
        compressChat: z.enum(COMPRESS_MODES),
        compressApi: z.enum(COMPRESS_MODES),
        presets: z.array(fusionPresetSchema).max(FUSION_PRESETS_MOST),
        /** The panel plain `fusion` runs on; null: Polar picks one. */
        defaultPreset: z.string().regex(NAME).nullable()
    })
    .superRefine((value, context) => {
        const names = new Set<string>();
        value.presets.forEach((preset, index) => {
            if (names.has(preset.name)) {
                context.addIssue({ code: "custom", path: ["presets", index, "name"], message: "duplicate" });
            }
            names.add(preset.name);
            const members = new Set(preset.panel.map((member) => `${member.provider}/${member.model}`));
            if (members.size !== preset.panel.length) {
                context.addIssue({ code: "custom", path: ["presets", index, "panel"], message: "duplicate" });
            }
        });
        if (value.defaultPreset && !names.has(value.defaultPreset)) {
            context.addIssue({ code: "custom", path: ["defaultPreset"], message: "unknown" });
        }
    });
export type QualitySettings = z.infer<typeof qualitySettingsSchema>;

export const DEFAULT_QUALITY_SETTINGS: QualitySettings = {
    compressChat: "off",
    compressApi: "off",
    presets: [],
    defaultPreset: null
};

/** A compatible-API request's own Fusion panel, over the saved one. */
export const fusionRequestSchema = z
    .object({
        preset: z.string().regex(NAME).optional(),
        /** `provider/model` ids, as `/v1/models` lists them. */
        panel: z.array(z.string().trim().min(3).max(265)).min(1).max(FUSION_PANEL_MOST).optional(),
        judge: z.string().trim().min(3).max(265).optional(),
        strategy: z.enum(FUSION_STRATEGIES).optional()
    })
    .strict();
export type FusionRequest = z.infer<typeof fusionRequestSchema>;

/** The preset name a Fusion model id names: "" for plain `fusion`, null when
 *  the id is not a Fusion one. Pure. */
export function fusionPresetOf(id: string): string | null {
    const trimmed = id.trim();
    const bare = trimmed.startsWith(`${FUSION_PROVIDER}/`) ? trimmed.slice(FUSION_PROVIDER.length + 1) : trimmed;
    if (bare === FUSION_MODEL) return "";
    if (!bare.startsWith(`${FUSION_MODEL}:`)) return null;
    const name = bare.slice(FUSION_MODEL.length + 1);
    return NAME.test(name) ? name : null;
}

/** A `provider/model` id read into its parts, or null. */
export function memberRefOf(id: string): FusionMemberRef | null {
    const slash = id.indexOf("/");
    if (slash <= 0 || slash === id.length - 1) return null;
    return { provider: id.slice(0, slash), model: id.slice(slash + 1) };
}

export type { CompressMode, FusionStrategy };

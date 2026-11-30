/**
 * Fusion as Polar's picker lists it: one more group after the person's
 * providers, with plain Fusion and each of their named panels. Listed only
 * when they hold more than one model, since a panel of one is just that
 * model. Server-only.
 */

import type { PolarModelOption, PolarProviderOption } from "@/lib/polar/models";
import { qualitySettings } from "@/lib/polar/quality/settings";
import { FUSION_MODEL, FUSION_PROVIDER } from "@/lib/polar/quality/settings-shared";

export interface FusionPickerWords {
    /** The group's name ("Fusion"). */
    name: string;
    /** The line under it. */
    note: string;
    /** A named panel's entry, with `{name}` in it. */
    preset: (name: string) => string;
}

/** The picker's Fusion group for these providers, or null. Pure. */
export function fusionPickerGroup(
    providers: readonly PolarProviderOption[],
    presets: readonly { name: string }[],
    words: FusionPickerWords
): PolarProviderOption | null {
    const models = providers.filter((entry) => entry.provider !== FUSION_PROVIDER).flatMap((entry) => entry.models);
    if (models.length < 2) return null;
    const payers = [...new Set(providers.flatMap((entry) => entry.payers))];
    // What the panel can do is what its weakest member can: no files unless
    // every model reads them; the window of the smallest one.
    const windows = models.map((model) => model.providerContextTokens ?? model.contextTokens).filter((tokens) => tokens > 0);
    const option = (model: string, name: string): PolarModelOption => ({
        provider: FUSION_PROVIDER,
        providerName: words.name,
        model,
        name,
        reasoning: true,
        attachment: models.every((entry) => entry.attachment),
        contextTokens: windows.length > 0 ? Math.min(...windows) : 0,
        providerContextTokens: null,
        costInput: null,
        costOutput: null,
        inputs: [],
        releaseDate: null
    });
    return {
        provider: FUSION_PROVIDER,
        name: words.name,
        payers,
        note: words.note,
        models: [option(FUSION_MODEL, words.name), ...presets.map((preset) => option(`${FUSION_MODEL}:${preset.name}`, words.preset(preset.name)))]
    };
}

/** The group for this person, read from their settings. */
export async function fusionPickerProvider(
    userId: string,
    providers: readonly PolarProviderOption[],
    words: FusionPickerWords
): Promise<PolarProviderOption | null> {
    if (providers.reduce((sum, entry) => sum + entry.models.length, 0) < 2) return null;
    const { presets } = await qualitySettings(userId);
    return fusionPickerGroup(providers, presets, words);
}

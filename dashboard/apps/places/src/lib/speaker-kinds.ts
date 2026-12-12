/**
 * A soundbar or a speaker: how loud it is, whether it is muted, what it is
 * playing from and the sound mode it is in, with what it can be set to.
 *
 * Inputs and sound modes are Places' own words (`hdmi`, `cinema`), translated
 * from the maker's numbers by the driver. A word this build has no name for -
 * a newer model's input - travels as `input-23` or `mode-23` and is shown as
 * "Input 23", so it can still be picked rather than hidden.
 *
 * Pure and client-safe, like `device-kinds`, which re-exports it.
 */

import { z } from "zod";
import type { PlacesTranslator } from "./i18n";
import { englishPlaces as en, type PlacesKey } from "../../messages";

/** The loudest any unit is believed to go when it states its own range. */
const VOLUME_CEILING = 1000;
const LIST_MAX = 64;

/** An input or a sound mode, as a word: lowercase, digits and dashes. */
const word = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const volume = z.number().int().min(0).max(VOLUME_CEILING);

/**
 * What a speaker last reported, one document on its row. Every field reads
 * on its own: a field missing or malformed is null, not the document lost.
 */
export const speakerSettingsSchema = z.object({
    volume: volume.nullable().catch(null),
    min: volume.catch(0),
    max: volume.catch(0),
    muted: z.boolean().nullable().catch(null),
    input: word.nullable().catch(null),
    inputs: z.array(word).max(LIST_MAX).catch([]),
    sound: word.nullable().catch(null),
    sounds: z.array(word).max(LIST_MAX).catch([])
});

export type SpeakerSettings = z.infer<typeof speakerSettingsSchema>;

/** A stored document as settings, or null for anything that is not one. */
export function speakerSettings(value: unknown): SpeakerSettings | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const parsed = speakerSettingsSchema.safeParse(value);
    if (!parsed.success) return null;
    const view = {
        ...parsed.data,
        inputs: [...new Set(parsed.data.inputs)],
        sounds: [...new Set(parsed.data.sounds)]
    };
    // A range that is not one is no range: the volume cannot be set.
    if (view.max <= view.min) return { ...view, volume: null, min: 0, max: 0 };
    if (view.volume !== null && (view.volume < view.min || view.volume > view.max))
        view.volume = null;
    return view;
}

/** Whether the volume can be set at all: the unit has said its range. */
export function hasVolume(view: SpeakerSettings | null | undefined): boolean {
    return !!view && view.max > view.min;
}

// --- changing one -------------------------------------------------------------

export const speakerCommandSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("set-volume"), volume }),
    z.object({ action: z.literal("set-mute"), on: z.boolean() }),
    z.object({ action: z.literal("set-input"), input: word }),
    z.object({ action: z.literal("set-sound"), sound: word })
]);
export type SpeakerCommand = z.infer<typeof speakerCommandSchema>;

/** The actions only a speaker takes. */
export const SPEAKER_ACTIONS = ["set-volume", "set-mute", "set-input", "set-sound"] as const;

/** Why a command cannot go to this speaker, or null when it can. */
export function speakerCommandIssue(
    view: SpeakerSettings | null,
    command: SpeakerCommand
): string | null {
    if (!view) return "That device has not said what it can be set to yet";
    switch (command.action) {
        case "set-volume":
            return hasVolume(view) && command.volume >= view.min && command.volume <= view.max
                ? null
                : "That volume is not one this speaker accepts";
        case "set-mute":
            return null;
        case "set-input":
            return view.inputs.includes(command.input)
                ? null
                : "That input is not one this speaker has";
        case "set-sound":
            return view.sounds.includes(command.sound)
                ? null
                : "That sound mode is not one this speaker has";
    }
}

export function applySpeaker(view: SpeakerSettings, command: SpeakerCommand): SpeakerSettings {
    switch (command.action) {
        case "set-volume":
            return { ...view, volume: command.volume };
        case "set-mute":
            return { ...view, muted: command.on };
        case "set-input":
            return { ...view, input: command.input };
        case "set-sound":
            return { ...view, sound: command.sound };
    }
}

// --- words ------------------------------------------------------------------------

function named(group: "inputs" | "sounds", value: string, t: PlacesTranslator): string {
    const key = `devices.speaker.${group}.${value}`;
    if (t.has(key)) return t(key as PlacesKey);
    const number = /-(\d+)$/.exec(value)?.[1] ?? value;
    return group === "inputs"
        ? t("devices.speaker.otherInput", { number })
        : t("devices.speaker.otherSound", { number });
}

export function speakerInputText(input: string, t: PlacesTranslator = en): string {
    return named("inputs", input, t);
}

export function speakerSoundText(sound: string, t: PlacesTranslator = en): string {
    return named("sounds", sound, t);
}

/** The volume as a share of the unit's range, for a reader who does not know
 *  that this one stops at 40. */
export function volumePercent(view: SpeakerSettings): number | null {
    if (!hasVolume(view) || view.volume === null) return null;
    return Math.round(((view.volume - view.min) / (view.max - view.min)) * 100);
}

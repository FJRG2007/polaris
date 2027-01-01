/**
 * The speech-to-speech models a Polar call can run on, what each one offers
 * (voices, speed, what it can see), and the person's own voice settings.
 *
 * Every id and voice name is from the provider's own documentation:
 * developers.openai.com (realtime and GPT-Live guides), aistudio.google.com
 * (models, Live API capabilities, speech generation) and ElevenLabs agents.
 *
 * Client-safe: no server imports.
 */

import { z } from "zod";

export type VoiceProtocol = "openai-live" | "openai-realtime" | "gemini" | "elevenlabs";

/** How a model takes in a camera or a shared screen: a live video track, frames
 *  sent as they change, one frame with each thing said, or not at all. */
export type VoiceSight = "video" | "frames" | "turns" | "none";

export interface VoiceModel {
    id: string;
    provider: "openai" | "google-ai" | "elevenlabs";
    label: string;
    protocol: VoiceProtocol;
    voices: readonly string[];
    sight: VoiceSight;
    /** The speeds it can talk at, or none offered. */
    speeds: readonly number[];
    /** Whether the voice may be heard before a call: its speech API has it. */
    previews: (voice: string) => boolean;
}

export const VOICE_SPEEDS = [0.75, 1, 1.25, 1.5] as const;

/** Voices of the Realtime API, which OpenAI's speech API has too. */
export const OPENAI_VOICES: readonly string[] = [
    "marin",
    "cedar",
    "alloy",
    "ash",
    "ballad",
    "coral",
    "echo",
    "sage",
    "shimmer",
    "verse"
];

const OPENAI_LIVE_VOICES: readonly string[] = [
    "marin",
    "yomna",
    "nader",
    "pearl",
    "quartz",
    "ripple",
    "halo",
    "vesper",
    "aabha",
    "willow",
    "stone",
    "gleam",
    "meridian",
    "bossa",
    "tempo",
    "beacon",
    "delta",
    "cinder",
    "calandria",
    "compas",
    "hornero",
    "luciernaga",
    "destello",
    "senda",
    "lino",
    "nuri",
    "juni",
    "flitz",
    "brise",
    "sillage",
    "nira",
    "harema",
    "shida",
    "noeul",
    "sandeul",
    "bailin",
    "tanyang",
    "yaz",
    "orkun"
];

export const GEMINI_VOICES: readonly string[] = [
    "Kore",
    "Zephyr",
    "Puck",
    "Charon",
    "Fenrir",
    "Leda",
    "Orus",
    "Aoede",
    "Callirrhoe",
    "Autonoe",
    "Enceladus",
    "Iapetus",
    "Umbriel",
    "Algieba",
    "Despina",
    "Erinome",
    "Algenib",
    "Rasalgethi",
    "Laomedeia",
    "Achernar",
    "Alnilam",
    "Schedar",
    "Gacrux",
    "Pulcherrima",
    "Achird",
    "Zubenelgenubi",
    "Vindemiatrix",
    "Sadachbia",
    "Sadaltager",
    "Sulafat"
];

/** A voice's name as it is shown. */
export const voiceName = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

const inSpeechApi = (voice: string) => OPENAI_VOICES.includes(voice);

const realtime = (id: string, label: string): VoiceModel => ({
    id,
    provider: "openai",
    label,
    protocol: "openai-realtime",
    voices: OPENAI_VOICES,
    sight: "turns",
    speeds: VOICE_SPEEDS,
    previews: inSpeechApi
});

const live = (id: string, label: string, sight: VoiceSight): VoiceModel => ({
    id,
    provider: "openai",
    label,
    protocol: "openai-live",
    voices: OPENAI_LIVE_VOICES,
    sight,
    speeds: [],
    previews: inSpeechApi
});

const gemini = (id: string, label: string): VoiceModel => ({
    id,
    provider: "google-ai",
    label,
    protocol: "gemini",
    voices: GEMINI_VOICES,
    sight: "frames",
    speeds: [],
    previews: () => true
});

/** Every model a call can open on; the first of a provider is its default. */
export const VOICE_MODELS: readonly VoiceModel[] = [
    realtime("gpt-realtime-2.1", "GPT Realtime 2.1"),
    realtime("gpt-realtime-2.1-mini", "GPT Realtime 2.1 mini"),
    live("gpt-live-1.2", "GPT-Live 1.2", "video"),
    // OpenAI documents video for 1.2 only.
    live("gpt-live-1.1", "GPT-Live 1.1", "none"),
    gemini("gemini-live-1", "Gemini Live 1"),
    gemini("gemini-4-live", "Gemini 4 Live"),
    gemini("gemini-3.8-live", "Gemini 3.8 Live"),
    {
        id: "elevenlabs-agent",
        provider: "elevenlabs",
        label: "ElevenLabs Agents",
        protocol: "elevenlabs",
        // The voice is the one set on the agent of the account.
        voices: [],
        sight: "none",
        speeds: [],
        previews: () => false
    }
];

export function voiceModel(id: string | null | undefined): VoiceModel | null {
    return VOICE_MODELS.find((model) => model.id === id) ?? null;
}

/** The languages offered beside the interface's own. */
export const VOICE_LANGUAGES = [
    "en-US",
    "es-ES",
    "fr-FR",
    "de-DE",
    "it-IT",
    "pt-BR",
    "ja-JP",
    "ko-KR",
    "zh-CN",
    "hi-IN",
    "ar-EG",
    "tr-TR"
] as const;

export const voiceSettingsSchema = z.object({
    /** The call model picked, or null for the provider's default. */
    model: z.string().max(64).nullable().catch(null).default(null),
    /** The voice picked per model id. */
    voices: z.record(z.string().max(64), z.string().max(64)).catch({}).default({}),
    speed: z.number().min(0.75).max(1.5).catch(1).default(1),
    /** A BCP 47 tag, or empty for the interface's language. */
    language: z
        .enum(["", ...VOICE_LANGUAGES])
        .catch("")
        .default(""),
    handsFree: z.boolean().catch(true).default(true),
    captions: z.boolean().catch(true).default(true)
});

export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = voiceSettingsSchema.parse({});

/** A change to some of the settings (`PATCH /api/polar/voice/settings`). */
export const voiceSettingsPatchSchema = z
    .object({
        model: z.string().max(64).nullable(),
        voice: z.object({ model: z.string().max(64), voice: z.string().max(64) }),
        speed: z.number().min(0.75).max(1.5),
        language: z.enum(["", ...VOICE_LANGUAGES]),
        handsFree: z.boolean(),
        captions: z.boolean()
    })
    .partial()
    .strict();

export type VoiceSettingsPatch = z.infer<typeof voiceSettingsPatchSchema>;

/** The settings with a change applied. A voice is kept for its own model. Pure. */
export function patchVoiceSettings(
    settings: VoiceSettings,
    patch: VoiceSettingsPatch
): VoiceSettings {
    const { voice, ...rest } = patch;
    const voices = voice ? { ...settings.voices, [voice.model]: voice.voice } : settings.voices;
    return { ...settings, ...rest, voices };
}

/** The voice a model talks in: the one picked for it while it still has it,
 *  else its first. Empty for a model with none to choose. */
export function voiceFor(model: VoiceModel, settings: Pick<VoiceSettings, "voices">): string {
    const picked = settings.voices[model.id];
    return picked && model.voices.includes(picked) ? picked : (model.voices[0] ?? "");
}

/** The order `liveVoiceProvider` picks providers in. */
const PROVIDER_ORDER = ["openai", "google-ai", "elevenlabs"];

/**
 * The model a call opens on among the providers a key is held for: the person's
 * pick while its key is there, else the first of the preferred provider, else
 * the first held. Null without a key for any.
 */
export function pickVoiceModel(
    held: readonly string[],
    picked: string | null | undefined,
    prefer: string | null = null
): VoiceModel | null {
    const usable = VOICE_MODELS.filter((model) => held.includes(model.provider));
    return (
        usable.find((model) => model.id === picked) ??
        usable.find((model) => model.provider === prefer) ??
        PROVIDER_ORDER.flatMap((slug) => usable.filter((model) => model.provider === slug))[0] ??
        null
    );
}

/** What the voice settings route answers. */
export interface VoiceSetup {
    settings: VoiceSettings;
    /** The providers the person's own key can call on. */
    providers: string[];
}

export const HISTORY_MOST = 12;
export const HISTORY_LINE_MAX = 600;

/** One earlier line of the chat, carried into a call that opens or reopens. */
export const historyLineSchema = z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string().trim().min(1).max(HISTORY_LINE_MAX)
});

export type HistoryLine = z.infer<typeof historyLineSchema>;

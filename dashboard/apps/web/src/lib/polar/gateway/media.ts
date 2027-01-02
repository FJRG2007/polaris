/**
 * Images, speech and transcription through the gateway: which of this
 * person's keys can make each, and the AI SDK model for it.
 *
 * Transcription and speech reuse what Polar's own voice uses
 * (`voice.ts`, `transcription.ts`): the same catalog, the same keys, the same
 * model factories. Images come from the one media catalog (`media/catalog.ts`).
 *
 * A model id is `provider/model`, or a bare model id found in a catalog;
 * absent or unknown, the first model this person holds a key for.
 *
 * Server-only apart from the pure helpers.
 */

import { UNRESTRICTED, allowsModel } from "@/lib/polar/company/rules";
import type { ImageModel, SpeechModel } from "ai";
import { createFal } from "@ai-sdk/fal";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { MEDIA_MODELS } from "@/lib/polar/media/catalog";
import type { ChatCredential } from "@/lib/agents/model-keys";
import { polarCredentialFor, polarCredentialsFor, polarKeySources, type PolarAccess } from "@/lib/polar/access";
import { PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { TRANSCRIPTION_PROVIDERS, transcriptionId } from "@/lib/polar/transcription";
import { VOICE_PROVIDERS, type VoiceProvider } from "@/lib/polar/voice";
import type { AppRules } from "@/lib/polar/gateway/app-rules";
import { appPermits } from "@/lib/polar/gateway/app-resolve";

export interface ImageCatalogEntry {
    provider: string;
    model: string;
}

export const IMAGE_MODELS: readonly ImageCatalogEntry[] = MEDIA_MODELS.filter(
    (entry) => entry.kind === "image"
).map(({ provider, model }) => ({ provider, model }));

/** Ids once offered here that their provider has shut down or dropped. A
 *  client still asking for one gets a live model from the same provider. */
// i18n-ignore: model ids.
export const RETIRED_IMAGE_MODELS: Readonly<Record<string, string>> = {
    "gpt-image-1": "openai",
    "gpt-image-1-mini": "openai",
    "dall-e-3": "openai",
    "dall-e-2": "openai",
    "gemini-2.5-flash-image": "google-ai",
    "imagen-4.0-generate-001": "google-ai",
    "grok-2-image": "xai",
    "black-forest-labs/FLUX.1-schnell": "togetherai"
};

/** The catalog entries an id may mean, best match first. Pure. */
export function catalogMatches<T extends { provider: string; model: string }>(
    catalog: readonly T[],
    asked: string | null | undefined,
    held: { has(slug: string): boolean }
): T[] {
    const usable = catalog.filter((entry) => held.has(entry.provider));
    const id = asked?.trim() ?? "";
    if (!id) return usable;
    const retired = Object.entries(RETIRED_IMAGE_MODELS).find(
        ([model, provider]) => id === model || id === `${provider}/${model}`
    );
    if (retired) {
        const same = usable.filter((entry) => entry.provider === retired[1]);
        return same.length > 0 ? same : usable;
    }
    const exact = usable.filter(
        (entry) => `${entry.provider}/${entry.model}` === id || entry.model === id
    );
    if (exact.length > 0) return exact;
    // A `provider/model` the catalog does not list, on a provider it does.
    const slash = id.indexOf("/");
    if (slash > 0) {
        const provider = id.slice(0, slash);
        const sample = usable.find((entry) => entry.provider === provider);
        if (sample) return [{ ...sample, model: id.slice(slash + 1) }];
    }
    return [];
}

const XAI_BASE = "https://api.x.ai/v1";

/** The AI SDK image model for an entry on one key, or null. */
export function imageModelFor(
    entry: ImageCatalogEntry,
    credential: ChatCredential
): ImageModel | null {
    const apiKey = credential.secret;
    switch (entry.provider) {
        case "openai":
            return createOpenAI({ apiKey }).image(entry.model);
        case "google-ai":
            return createGoogle({ apiKey }).image(entry.model);
        case "fal":
            return createFal({ apiKey }).image(entry.model);
        case "xai":
            return createOpenAICompatible({ name: "xai", baseURL: XAI_BASE, apiKey }).imageModel(
                entry.model
            );
        default: {
            const endpoint = PROVIDER_ENDPOINTS[entry.provider];
            if (endpoint?.api !== "openai") return null;
            return createOpenAICompatible({
                name: entry.provider,
                baseURL: endpoint.baseUrl,
                apiKey
            }).imageModel(entry.model);
        }
    }
}

export interface ResolvedMedia<Model> {
    model: Model;
    provider: string;
    modelId: string;
    credential: ChatCredential;
}

/** The key a media call spends: the usual one, or, for an app held to chosen
 *  connections, the first of them that may serve this model. */
async function appCredential(
    userId: string,
    provider: string,
    model: string,
    access: PolarAccess,
    rules: AppRules | null | undefined
): Promise<ChatCredential | null> {
    if (!rules || rules.access === "all")
        return polarCredentialFor(userId, provider, null, access);
    const keys = await polarCredentialsFor(userId, provider, null, access);
    return keys.find((key) => appPermits(rules, provider, model, key.keyId ?? null)) ?? null;
}

/** The first image model asked for that a key is held for. */
export async function resolveImageModel(
    userId: string,
    access: PolarAccess,
    asked: string | null | undefined,
    rules?: AppRules | null
): Promise<ResolvedMedia<ImageModel> | null> {
    const held = await polarKeySources(userId, access);
    for (const entry of catalogMatches(IMAGE_MODELS, asked, held)) {
        if (!allowsModel(access.company ?? UNRESTRICTED, entry.provider, entry.model)) continue;
        const credential = await appCredential(userId, entry.provider, entry.model, access, rules);
        if (!credential) continue;
        const model = imageModelFor(entry, credential);
        if (model) return { model, provider: entry.provider, modelId: entry.model, credential };
    }
    return null;
}

/** OpenAI's speech model ids, which a client sends without a provider. */
const OPENAI_SPEECH_IDS = new Set(["tts-1", "tts-1-hd", "gpt-4o-mini-tts"]);
/** OpenAI's voices: a voice from this list is only meaningful there. */
export const OPENAI_VOICES = new Set([
    "alloy",
    "ash",
    "ballad",
    "coral",
    "echo",
    "fable",
    "nova",
    "onyx",
    "sage",
    "shimmer",
    "verse"
]);

/** The speech providers to try for an id, best first. Pure. */
export function speechOrder(
    asked: string | null | undefined,
    held: { has(slug: string): boolean }
): { provider: VoiceProvider; model: string | null }[] {
    const usable = VOICE_PROVIDERS.filter((provider) => held.has(provider.slug));
    const id = asked?.trim() ?? "";
    if (OPENAI_SPEECH_IDS.has(id)) {
        return usable
            .filter((provider) => provider.slug === "openai")
            .map((provider) => ({ provider, model: id }));
    }
    if (id.startsWith("eleven_")) {
        return usable
            .filter((provider) => provider.slug === "elevenlabs")
            .map((provider) => ({ provider, model: id }));
    }
    const slash = id.indexOf("/");
    if (slash > 0) {
        const slug = id.slice(0, slash);
        return usable
            .filter((provider) => provider.slug === slug)
            .map((provider) => ({ provider, model: id.slice(slash + 1) }));
    }
    return usable.map((provider) => ({ provider, model: null }));
}

/** The speech model for a provider on one key, the client's model id in place
 *  of the default where the provider is one that takes it. */
function speechModelOf(provider: VoiceProvider, model: string | null, apiKey: string): SpeechModel {
    if (model && provider.slug === "openai") return createOpenAI({ apiKey }).speech(model);
    return provider.model(apiKey);
}

export interface ResolvedSpeech extends ResolvedMedia<SpeechModel> {
    voice: string;
    mediaType: string;
}

/** The voice a request asked for on this provider, or the provider's own. Pure. */
export function voiceFor(
    provider: Pick<VoiceProvider, "slug" | "voice">,
    asked: string | null | undefined
): string {
    const voice = asked?.trim();
    if (!voice) return provider.voice;
    if (provider.slug === "openai") return OPENAI_VOICES.has(voice) ? voice : provider.voice;
    // Another provider's voices are its own ids; an OpenAI name means nothing there.
    return OPENAI_VOICES.has(voice) ? provider.voice : voice.slice(0, 100);
}

export async function resolveSpeechModel(
    userId: string,
    access: PolarAccess,
    asked: string | null | undefined,
    voice: string | null | undefined,
    rules?: AppRules | null
): Promise<ResolvedSpeech | null> {
    const held = await polarKeySources(userId, access);
    for (const { provider, model } of speechOrder(asked, held)) {
        if (!allowsModel(access.company ?? UNRESTRICTED, provider.slug, model ?? "default")) continue;
        const credential = await appCredential(
            userId,
            provider.slug,
            model ?? "default",
            access,
            rules
        );
        if (!credential) continue;
        return {
            model: speechModelOf(provider, model, credential.secret),
            provider: provider.slug,
            modelId: model ?? "default",
            credential,
            voice: voiceFor(provider, voice),
            mediaType: provider.mediaType
        };
    }
    return null;
}

/** The transcription pick (`provider/model`) an OpenAI-style id means: a
 *  catalog `provider/model` as it is, a bare model id the catalog lists, else
 *  null for the person's own default. Pure. */
export function transcriptionPick(asked: string | null | undefined): string | null {
    const id = asked?.trim() ?? "";
    if (!id) return null;
    for (const provider of TRANSCRIPTION_PROVIDERS) {
        for (const model of provider.models) {
            const full = transcriptionId(provider.slug, model.id);
            if (id === full || id === model.id) return full;
        }
    }
    return null;
}

/** Polar, the AI gateway of your own Polaris, as an AI SDK provider. */

import { gatewayFetch } from "./fetch.js";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { connectionOf, type TransportOptions } from "@onpolaris/polar/transport";
import type { EmbeddingModelV4, ImageModelV4, LanguageModelV4, SpeechModelV4, TranscriptionModelV4 } from "@ai-sdk/provider";

export type PolarProviderOptions = Pick<
    TransportOptions,
    "baseUrl" | "apiKey" | "fetch" | "headers" | "dangerouslyAllowBrowser"
>;

export interface PolarProvider {
    /** The model named, or "auto" for Polar to choose. */
    (modelId?: string): LanguageModelV4;
    readonly specificationVersion: "v4";
    languageModel(modelId?: string): LanguageModelV4;
    embeddingModel(modelId?: string): EmbeddingModelV4;
    imageModel(modelId?: string): ImageModelV4;
    speechModel(modelId?: string): SpeechModelV4;
    transcriptionModel(modelId?: string): TranscriptionModelV4;
}

export function createPolar(options: PolarProviderOptions = {}): PolarProvider {
    const { address, apiKey } = connectionOf(options);
    const settings = {
        name: "polar",
        baseURL: address.base,
        // The OpenAI provider insists on one; with a URL token it is removed before sending.
        apiKey: apiKey ?? "url-token",
        headers: { ...options.headers },
        fetch: gatewayFetch({ base: address.base, legacy: address.legacy, apiKey, fetch: options.fetch })
    };
    const chat = createOpenAICompatible({ ...settings, includeUsage: true, supportsStructuredOutputs: true });
    const audio = createOpenAI(settings);

    const languageModel = (modelId = "auto") => chat.chatModel(modelId);
    return Object.assign((modelId?: string) => languageModel(modelId), {
        specificationVersion: "v4" as const,
        languageModel,
        embeddingModel: (modelId = "auto") => chat.embeddingModel(modelId),
        imageModel: (modelId = "auto") => chat.imageModel(modelId),
        speechModel: (modelId = "auto") => audio.speech(modelId),
        transcriptionModel: (modelId = "auto") => audio.transcription(modelId)
    });
}

let shared: PolarProvider | undefined;
const byEnvironment = () => (shared ??= createPolar());

/** The provider from `POLARIS_URL` and `POLAR_API_KEY`, read on first use. */
export const polar: PolarProvider = Object.assign((modelId?: string) => byEnvironment()(modelId), {
    specificationVersion: "v4" as const,
    languageModel: (modelId?: string) => byEnvironment().languageModel(modelId),
    embeddingModel: (modelId?: string) => byEnvironment().embeddingModel(modelId),
    imageModel: (modelId?: string) => byEnvironment().imageModel(modelId),
    speechModel: (modelId?: string) => byEnvironment().speechModel(modelId),
    transcriptionModel: (modelId?: string) => byEnvironment().transcriptionModel(modelId)
});

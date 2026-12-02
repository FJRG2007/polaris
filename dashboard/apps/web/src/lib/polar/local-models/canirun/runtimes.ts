/**
 * Which runtime should run a model on a machine, and why. The comparison
 * behind every rule, with its sources, is `docs/local-model-runtimes.md`.
 *
 * Two answers per model: the fastest runtime for that model and that
 * hardware, and the one it will actually run on here - the fastest of those
 * Polaris installs on that kind of machine. When they differ the screen says
 * so, rather than pretending the one at hand is the best there is. Pure.
 */

import * as core from "@polaris/core";
import type { FitEngine } from "../fit";

/** Every runtime the comparison covers; only `INSTALLED_BY_POLARIS` are set up from the screen. */
export const RUNTIMES = ["llamacpp", "ollama", "mlx", "vllm", "sglang", "exllama", "comfyui", "whispercpp"] as const;
export type Runtime = (typeof RUNTIMES)[number];

/** What Polaris installs, per kind of machine: a server runs Ollama and
 *  llama.cpp containers, and vLLM and SGLang ones where its NVIDIA cards can
 *  run them (the caller drops those two where they cannot, `servingRefusal`);
 *  a computer the Ollama the desktop app installs, and llama.cpp's
 *  `llama-server` as well once its app has `local-runtime`. */
export const INSTALLED_BY_POLARIS: Record<"server" | "computer" | "computerRuntime", readonly FitEngine[]> = {
    server: ["vllm", "sglang", "llamacpp", "ollama"],
    computer: ["ollama"],
    computerRuntime: ["llamacpp", "ollama"]
};

export type HardwareClass = "nvidia" | "amd" | "intel" | "apple" | "cpu";

/** Why a runtime is the pick; the screen words each. */
export type RuntimeReason = "gguf-native" | "vendor-cards" | "apple-mlx" | "cpu-only" | "diffusion" | "audio" | "only-here" | "batching" | "prefix-cache";

/** What decides between llama.cpp and vLLM or SGLang for one model on an NVIDIA machine. */
export interface ServingFacts {
    /** The machine's cards can run vLLM and SGLang (`servingRefusal` is null). */
    readonly eligible: boolean;
    /** The model fits whole on the cards: neither engine offloads to the processor. */
    readonly fitsWhole: boolean;
    /** Agents and code: long system prompts and tool definitions repeated on every turn. */
    readonly agentic: boolean;
}

export type ModelKind = "text" | "image" | "audio";

export interface RuntimeChoice {
    readonly best: Runtime;
    readonly bestReason: RuntimeReason;
    /** What it runs on here; null when nothing Polaris installs on this machine runs it. */
    readonly here: FitEngine | null;
    readonly hereReason: RuntimeReason | null;
}

/** The card that does the work: the first discrete one, an Apple chip, else the processor. Pure. */
export function hardwareClass(hardware: core.LocalHardware | null): HardwareClass {
    if (!hardware) return "cpu";
    if (hardware.gpus.some((gpu) => gpu.vendor === "apple")) return "apple";
    const card = hardware.gpus.find((gpu) => !gpu.unified && gpu.vramBytes > 0);
    if (card?.vendor === "nvidia" || card?.vendor === "amd" || card?.vendor === "intel") return card.vendor;
    return "cpu";
}

/** The kind of model from its uses: an image or video generator, speech, else text. Pure. */
export function modelKind(uses: readonly string[]): ModelKind {
    if (uses.includes("image") || uses.includes("video")) return "image";
    if (uses.includes("audio") || uses.includes("speech") || uses.includes("asr")) return "audio";
    return "text";
}

/** Whether a model is used the way SGLang's prefix cache pays off most. Pure. */
export function isAgentic(uses: readonly string[]): boolean {
    return uses.some((use) => use === "code" || use === "tools" || use === "agents" || use === "rag");
}

/**
 * The fastest runtime for one GGUF-or-weights model on one machine, and what
 * it runs on here (`installed`, the runtimes this machine has; Polaris's
 * order of preference among them follows the same rules).
 *
 * On NVIDIA cards that can run them, a model that fits whole on the cards is
 * fastest on vLLM or SGLang: continuous batching keeps answering many people
 * at once at nearly one person's speed, where llama.cpp serves them in turn.
 * SGLang for agents and code, whose long shared prompts its prefix cache
 * keeps; vLLM otherwise. A model that does not fit whole stays on llama.cpp,
 * which offloads the rest to the processor. Pure.
 */
export function chooseRuntime(kind: ModelKind, hardware: HardwareClass, installed: readonly FitEngine[], serving: ServingFacts | null = null): RuntimeChoice {
    if (kind === "image") return { best: "comfyui", bestReason: "diffusion", here: null, hereReason: null };
    if (kind === "audio") return { best: "whispercpp", bestReason: "audio", here: null, hereReason: null };
    const batched = hardware === "nvidia" && serving !== null && serving.eligible && serving.fitsWhole;
    const best: { runtime: Runtime; reason: RuntimeReason } =
        hardware === "apple"
            ? { runtime: "mlx", reason: "apple-mlx" }
            : hardware === "amd" || hardware === "intel"
              ? { runtime: "llamacpp", reason: "vendor-cards" }
              : hardware === "cpu"
                ? { runtime: "llamacpp", reason: "cpu-only" }
                : batched
                  ? serving.agentic
                      ? { runtime: "sglang", reason: "prefix-cache" }
                      : { runtime: "vllm", reason: "batching" }
                  : { runtime: "llamacpp", reason: "gguf-native" };
    // Ollama's container is handed NVIDIA cards only (`fit.ts`): on AMD or
    // Intel it would leave the card idle, so it is the pick only when it is all there is.
    // vLLM and SGLang only where the model fits whole and the cards can run them.
    const serve: readonly FitEngine[] = batched ? (best.runtime === "sglang" ? ["sglang", "vllm"] : ["vllm", "sglang"]) : [];
    const order: readonly FitEngine[] = [...serve, "llamacpp", "ollama"];
    const here = order.find((engine) => installed.includes(engine)) ?? null;
    const hereReason: RuntimeReason | null =
        here === null ? null : here === best.runtime ? best.reason : installed.length === 1 ? "only-here" : here === "vllm" || here === "sglang" ? "batching" : batched ? "gguf-native" : best.reason;
    return { best: best.runtime, bestReason: best.reason, here, hereReason };
}

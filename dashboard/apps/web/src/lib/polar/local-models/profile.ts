/**
 * A model's load settings and default inference settings, as an Ollama
 * profile: a model Polaris creates `from` the downloaded one with those
 * `parameters` (`POST /api/create`), which shares its weights and costs no
 * disk. Every answer then names the profile, so the context length or GPU
 * layers a model was loaded with are the ones each request keeps - a request
 * naming the bare model would reload it with Ollama's defaults.
 *
 * The profile's name is derived from the model and the settings, so the same
 * settings always name the same profile and a change names a new one.
 *
 * Pure.
 */

import { createHash } from "node:crypto";
import { PROFILE_NAMESPACE } from "@/lib/polar/server-models/rows";
import { ollamaParameters, type InferenceParams, type LoadParams } from "./params";

/** A model name squeezed into Ollama's lower-case name characters. Pure. */
function slugOf(tag: string): string {
    const slug = tag
        .toLowerCase()
        .replace(/^hf\.co\//, "hf-")
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^[^a-z0-9]+/, "")
        .replace(/-+/g, "-")
        .slice(0, 60)
        .replace(/[^a-z0-9]+$/, "");
    return slug || "model";
}

/** Stable JSON: keys sorted, so the same settings always hash the same. Pure. */
function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value as Record<string, unknown>)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

export interface ProfilePlan {
    /** The profile's name, or null when nothing is set and the model answers as it is. */
    readonly tag: string | null;
    readonly body: { model: string; from: string; parameters: Record<string, number | boolean | string[]> } | null;
}

/** The profile one model's settings need, on one engine. Pure. */
export function profileFor(engineId: string, tag: string, load: LoadParams, inference: InferenceParams): ProfilePlan {
    const parameters = ollamaParameters(load, inference);
    if (Object.keys(parameters).length === 0) return { tag: null, body: null };
    const hash = createHash("sha256").update(`${engineId}\n${tag}\n${stable(parameters)}`).digest("hex").slice(0, 12);
    const name = `${PROFILE_NAMESPACE}${slugOf(tag)}:${hash}`;
    return { tag: name, body: { model: name, from: tag, parameters } };
}

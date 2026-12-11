/**
 * The compatible API's quality options, read from a request: the `fusion`
 * field a body may carry, and prompt compression asked with
 * `X-Polar-Compress` or set as the
 * person's default in Polar's settings. Server-only.
 */

import { compatError, type CompatError } from "@/lib/polar/compat/errors";
import type { CompatCall, PreparedCall } from "@/lib/polar/compat/run";
import { summarizerFor } from "@/lib/polar/quality/summarizer";
import {
    compressMessages,
    compressionHeaders,
    requestedCompression,
    type CompressMode,
    type CompressResult
} from "@/lib/polar/quality/compress";
import { qualitySettings } from "@/lib/polar/quality/settings";
import { fusionPresetOf, fusionRequestSchema, type FusionRequest } from "@/lib/polar/quality/settings-shared";

/** A body's `fusion` field, read; a field that does not read is the
 *  client's mistake, said as one. */
export function fusionFieldOf(body: Record<string, unknown>): FusionRequest | undefined | CompatError {
    if (body.fusion === undefined || body.fusion === null) return undefined;
    const parsed = fusionRequestSchema.safeParse(body.fusion);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    return compatError("invalid_request_error", `fusion.${issue?.path.join(".") || "body"}: ${issue?.message ?? "invalid"}`);
}

/** The mode a call runs in: its header, else the person's API default. */
export async function compressionModeFor(request: Request, userId: string): Promise<CompressMode> {
    return requestedCompression(request.headers) ?? (await qualitySettings(userId)).compressApi;
}

/**
 * Compresses a call's messages in place, when asked; null when nothing was
 * asked. A Fusion call is only compressed losslessly: its summary would be
 * written by a whole panel.
 */
export async function compressCall(
    request: Request,
    call: CompatCall,
    prepared: PreparedCall
): Promise<CompressResult | null> {
    const asked = await compressionModeFor(request, call.caller.userId);
    if (asked === "off") return null;
    const mode: CompressMode = fusionPresetOf(call.model) !== null && asked !== "lossless" ? "lossless" : asked;
    const summarize =
        mode === "standard" || mode === "aggressive"
            ? summarizerFor(call.caller.userId, prepared.resolved, call.signal, "api")
            : undefined;
    const result = await compressMessages(call.messages, mode, summarize);
    call.messages = result.messages;
    return result;
}

/** The response with the compression it ran under reported in its headers. */
export function withQualityHeaders(response: Response, result: CompressResult | null): Response {
    const headers = compressionHeaders(result);
    if (Object.keys(headers).length === 0) return response;
    const merged = new Headers(response.headers);
    for (const [name, value] of Object.entries(headers)) merged.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
}

/** The Fusion ids `/v1/models` lists: plain `fusion`, then each named panel. Pure. */
export function fusionModelEntries(presets: readonly { name: string }[]) {
    const entry = (id: string, name: string) => ({
        id,
        object: "model",
        created: 0,
        owned_by: "polaris",
        type: "model",
        display_name: name,
        created_at: "1970-01-01T00:00:00Z"
    });
    return [entry("fusion", "Fusion"), ...presets.map((preset) => entry(`fusion:${preset.name}`, `Fusion: ${preset.name}`))];
}

/** A model listing with the Fusion ids added at its end. */
export async function withFusionModels<
    L extends { data: Array<{ id: string }>; first_id: string | null; last_id: string | null }
>(listing: L, userId: string, usable: boolean): Promise<L> {
    if (!usable) return listing;
    const { presets } = await qualitySettings(userId);
    const data = [...listing.data, ...fusionModelEntries(presets)] as L["data"];
    return { ...listing, data, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null };
}

/**
 * `POST /v1/images/generations`: OpenAI's image API in front of Polar's keys
 * (platform.openai.com/docs/api-reference/images/create). Polaris keeps no
 * picture, so `response_format: "url"` is answered with a `data:` URL - a
 * link that needs nothing hosted and that every client can open.
 */

import { companyLimitReached } from "@/lib/polar/company/limits";
import { guardTexts } from "@/lib/polar/rules/guard";
import { generateImage } from "ai";
import { compatCaller } from "@/lib/polar/compat/auth";
import {
    compatError,
    errorResponse,
    isCompatError,
    providerError
} from "@/lib/polar/compat/errors";
import { readJsonBody } from "@/lib/polar/compat/run";
import { imageRequestSchema } from "@/lib/polar/compat/gateway-schemas";
import { answeredHeaders } from "@/lib/polar/gateway/answer-headers";
import { noteAppError } from "@/lib/polar/gateway/app-errors";
import { gatewayAdmission, usageClient } from "@/lib/polar/gateway/call";
import { appRoom } from "@/lib/polar/gateway/app-plan";
import { IMAGE_MODELS, resolveImageModel } from "@/lib/polar/gateway/media";
import { polarLimitReached, recordPolarUsage } from "@/lib/polar/usage";

/** One picture as OpenAI answers it. Pure. */
export function imageDatum(base64: string, mediaType: string, format: "url" | "b64_json") {
    return format === "url" ? { url: `data:${mediaType};base64,${base64}` } : { b64_json: base64 };
}

export async function createImages(request: Request): Promise<Response> {
    const caller = await compatCaller(request);
    if (isCompatError(caller)) return errorResponse(caller, "openai");
    const body = await readJsonBody(request, imageRequestSchema, caller);
    if (isCompatError(body)) return errorResponse(body, "openai");
    const admitted = await gatewayAdmission(caller, { perUser: true, feature: "media" });
    if (admitted) return errorResponse(admitted, "openai");

    const rules = await appRoom(caller.profile, (slug) =>
        IMAGE_MODELS.some((entry) => entry.provider === slug)
    );
    if (isCompatError(rules)) return errorResponse(rules, "openai");
    const resolved = await resolveImageModel(
        caller.userId,
        caller.access,
        body.model,
        rules
    );
    if (!resolved) {
        return errorResponse(
            compatError(
                body.model ? "not_found_error" : "permission_error",
                body.model
                    ? "This is not an image model Polaris can route to for this account."
                    : "No image model key is set up in Polaris. Add one in Polar's settings, or ask an administrator to share one."
            ),
            "openai"
        );
    }
    if (
        (resolved.credential.source === "instance" && (await polarLimitReached(caller.userId))) ||
        (await companyLimitReached(caller.userId, resolved.provider, resolved.modelId, resolved.credential))
    ) {
        return errorResponse(
            compatError(
                "rate_limit_error",
                "This account has reached the usage limit an administrator set for the shared model key."
            ),
            "openai"
        );
    }
    try {
        const [prompt] = await guardTexts(
            {
                userId: caller.userId,
                provider: resolved.provider,
                model: resolved.modelId,
                surface: "image"
            },
            [body.prompt]
        );
        const result = await generateImage({
            model: resolved.model,
            prompt: prompt!,
            n: body.n ?? 1,
            size: body.size as `${number}x${number}` | undefined,
            maxRetries: 0,
            abortSignal: request.signal
        });
        void recordPolarUsage({
            userId: caller.userId,
            threadId: null,
            messageId: null,
            provider: resolved.provider,
            model: resolved.modelId,
            payer: resolved.credential.source,
            usage: {
                inputTokens: result.usage?.inputTokens ?? 0,
                outputTokens: result.usage?.outputTokens ?? 0,
                costUsd: null
            },
            keyId: resolved.credential.keyId ?? null,
            surface: "api",
            gateway: usageClient(caller)
        }).catch((error: unknown) => {
            console.error(
                "polar api: usage not recorded",
                error instanceof Error ? error.message : error
            );
        });
        const format = body.response_format ?? "b64_json";
        return Response.json(
            {
                created: Math.floor(Date.now() / 1000),
                data: result.images.map((image) => imageDatum(image.base64, image.mediaType || "image/png", format))
            },
            { headers: answeredHeaders({ provider: resolved.provider, model: resolved.modelId }, 0) }
        );
    } catch (error) {
        const failed = providerError(error);
        noteAppError(caller, failed);
        return errorResponse(failed, "openai");
    }
}

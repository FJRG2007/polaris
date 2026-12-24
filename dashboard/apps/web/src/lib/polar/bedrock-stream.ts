/**
 * An Amazon Bedrock call that refuses to stream is asked again without
 * streaming, so the person gets the answer and learns why it came whole.
 *
 * ConverseStream needs `bedrock:InvokeModelWithResponseStream`, which an IAM
 * identity that can run Converse (`bedrock:InvokeModel`) may not hold, and a
 * model with `responseStreamingSupported` false refuses it outright. Both are
 * refused before the first token (a 403 AccessDeniedException, a 400
 * ValidationException), which is the only moment the same request can be sent
 * again without repeating anything the person has seen: once the stream has
 * opened, an error in it is the turn's failure like any other.
 *
 * The AWS ConverseStream reference:
 * docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html
 */

import type { LanguageModelMiddleware } from "ai";
import { bedrockStreamRefusal, type BedrockStreamRefusal } from "@/lib/polar/provider-failure";

/** Where the finished step carries why the answer was not streamed. */
export const STREAMLESS_NAMESPACE = "polar";

type Call = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0];
type Generated = Awaited<ReturnType<Call["doGenerate"]>>;

/** One whole answer as the stream it would have been: the shape the SDK's own
 *  simulated stream takes, plus why it came whole on the finish. Pure apart
 *  from reading `result`. */
function asStream(result: Generated, reason: BedrockStreamRefusal) {
    let id = 0;
    return new ReadableStream({
        start(controller) {
            controller.enqueue({ type: "stream-start", warnings: result.warnings });
            controller.enqueue({ type: "response-metadata", ...result.response });
            for (const part of result.content) {
                if (part.type === "text" || part.type === "reasoning") {
                    if (part.type === "text" && part.text.length === 0) continue;
                    const name = String(id++);
                    controller.enqueue({ type: `${part.type}-start`, id: name, providerMetadata: part.providerMetadata });
                    controller.enqueue({ type: `${part.type}-delta`, id: name, delta: part.text, providerMetadata: part.providerMetadata });
                    controller.enqueue({ type: `${part.type}-end`, id: name });
                } else {
                    controller.enqueue(part);
                }
            }
            controller.enqueue({
                type: "finish",
                finishReason: result.finishReason,
                usage: result.usage,
                providerMetadata: {
                    ...result.providerMetadata,
                    [STREAMLESS_NAMESPACE]: { streamless: reason }
                }
            });
            controller.close();
        }
    });
}

/** Asks again without streaming when the stream is refused for one of the two
 *  reasons above; every other refusal, and every call that gets going, is the
 *  caller's as it was. */
export function bedrockStreamFallback(): LanguageModelMiddleware {
    return {
        wrapStream: async ({ doStream, doGenerate, params }) => {
            try {
                return await doStream();
            } catch (error) {
                const reason = bedrockStreamRefusal(error);
                if (!reason || params.abortSignal?.aborted) throw error;
                console.warn(`polar: Bedrock refused to stream (${reason}); answering without streaming`);
                const result = await doGenerate();
                return { stream: asStream(result, reason), request: result.request, response: result.response };
            }
        }
    };
}

/** Why an answer was not streamed, from a finished step's provider metadata,
 *  or null for an answer that was. Pure. */
export function streamlessReason(metadata: unknown): BedrockStreamRefusal | null {
    if (typeof metadata !== "object" || metadata === null) return null;
    const mine = (metadata as Record<string, unknown>)[STREAMLESS_NAMESPACE];
    const value = typeof mine === "object" && mine !== null ? (mine as { streamless?: unknown }).streamless : null;
    return value === "permission" || value === "no-streaming" ? value : null;
}

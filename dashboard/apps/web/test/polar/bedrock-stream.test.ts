/**
 * A Bedrock stream that is refused before the first token is asked again
 * whole; anything else is left exactly as it was.
 */

import { describe, expect, it, vi } from "vitest";
import { bedrockStreamFallback, streamlessReason } from "@/lib/polar/bedrock-stream";

const DENIED =
    "User: arn:aws:iam::123456789012:user/polar is not authorized to perform: bedrock:InvokeModelWithResponseStream on resource: x";

function awsError(statusCode: number, type: string, message: string): Error {
    return Object.assign(new Error(message), {
        statusCode,
        responseHeaders: { "x-amzn-errortype": type },
        responseBody: JSON.stringify({ message })
    });
}

const generated = {
    content: [
        { type: "text", text: "Hello" },
        { type: "text", text: "" },
        { type: "tool-call", toolCallId: "1", toolName: "search", input: "{}" }
    ],
    finishReason: "stop",
    usage: { inputTokens: { total: 3 }, outputTokens: { total: 1 } },
    warnings: [],
    request: { body: "r" },
    response: { id: "abc", modelId: "m" },
    providerMetadata: { bedrock: { x: 1 } }
};

async function read(stream: ReadableStream): Promise<Array<Record<string, unknown>>> {
    const parts: Array<Record<string, unknown>> = [];
    const reader = stream.getReader();
    for (;;) {
        const next = await reader.read();
        if (next.done) return parts;
        parts.push(next.value as Record<string, unknown>);
    }
}

function run(doStream: () => Promise<unknown>, doGenerate = vi.fn(async () => generated), aborted = false) {
    const middleware = bedrockStreamFallback();
    const call = middleware.wrapStream!({
        doStream,
        doGenerate,
        params: { abortSignal: aborted ? AbortSignal.abort() : undefined }
    } as never) as Promise<{ stream: ReadableStream; response?: unknown }>;
    return { call, doGenerate };
}

describe("bedrockStreamFallback", () => {
    it("answers whole when the permission is missing, and says why on the finish", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { call, doGenerate } = run(async () => {
            throw awsError(403, "AccessDeniedException", DENIED);
        });
        const result = await call;
        const parts = await read(result.stream);
        expect(doGenerate).toHaveBeenCalledTimes(1);
        expect(parts.map((part) => part.type)).toEqual([
            "stream-start",
            "response-metadata",
            "text-start",
            "text-delta",
            "text-end",
            "tool-call",
            "finish"
        ]);
        expect(parts.find((part) => part.type === "text-delta")?.delta).toBe("Hello");
        const finish = parts.at(-1)!;
        expect(finish.finishReason).toBe("stop");
        expect(streamlessReason(finish.providerMetadata)).toBe("permission");
        expect((finish.providerMetadata as Record<string, unknown>).bedrock).toEqual({ x: 1 });
        expect(result.response).toEqual(generated.response);
    });

    it("answers whole for a model that does not stream", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { call } = run(async () => {
            throw awsError(400, "ValidationException", "This model doesn't support streaming.");
        });
        const parts = await read((await call).stream);
        expect(streamlessReason(parts.at(-1)!.providerMetadata)).toBe("no-streaming");
    });

    it("hands back a stream that opened as it is, without asking again", async () => {
        const opened = { stream: new ReadableStream(), request: {}, response: {} };
        const { call, doGenerate } = run(async () => opened);
        expect(await call).toBe(opened);
        expect(doGenerate).not.toHaveBeenCalled();
    });

    it("does not ask again for any other refusal", async () => {
        const throttled = awsError(429, "ThrottlingException", "Too many requests");
        const { call, doGenerate } = run(async () => {
            throw throttled;
        });
        await expect(call).rejects.toBe(throttled);
        expect(doGenerate).not.toHaveBeenCalled();
    });

    it("does not ask again once the turn was stopped", async () => {
        const denied = awsError(403, "AccessDeniedException", DENIED);
        const { call, doGenerate } = run(
            async () => {
                throw denied;
            },
            undefined,
            true
        );
        await expect(call).rejects.toBe(denied);
        expect(doGenerate).not.toHaveBeenCalled();
    });

    it("lets the whole call's own refusal through", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const noInvoke = awsError(
            403,
            "AccessDeniedException",
            "User: x is not authorized to perform: bedrock:InvokeModel on resource: y"
        );
        const { call } = run(
            async () => {
                throw awsError(403, "AccessDeniedException", DENIED);
            },
            vi.fn(async () => {
                throw noInvoke;
            }) as never
        );
        await expect(call).rejects.toBe(noInvoke);
    });
});

describe("streamlessReason", () => {
    it("reads only the two reasons", () => {
        expect(streamlessReason({ polar: { streamless: "permission" } })).toBe("permission");
        expect(streamlessReason({ polar: { streamless: "other" } })).toBeNull();
        expect(streamlessReason(undefined)).toBeNull();
        expect(streamlessReason({ bedrock: {} })).toBeNull();
    });
});

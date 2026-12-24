/**
 * What AWS answers when Bedrock refuses a streamed call, put in words that
 * name the missing permission or the model that does not stream.
 */

import { describe, expect, it } from "vitest";
import {
    bedrockModelAccessRefused,
    bedrockModelIdInvalid,
    bedrockStreamRefusal,
    classifyProviderFailure,
    decodePolarFailure,
    encodePolarFailure,
    type PolarFailure
} from "@/lib/polar/provider-failure";

/** What the AI SDK's APICallError carries for an AWS refusal: the status, the
 *  `x-amzn-ErrorType` header and a body with only a message. */
function awsError(statusCode: number, type: string, message: string): Error {
    return Object.assign(new Error(message), {
        statusCode,
        responseHeaders: { "x-amzn-ErrorType": `${type}:http://internal.amazon.com/coral/com.amazon.bedrock/` },
        responseBody: JSON.stringify({ message })
    });
}

const DENIED =
    "User: arn:aws:iam::123456789012:user/polar is not authorized to perform: bedrock:InvokeModelWithResponseStream on resource: arn:aws:bedrock:us-east-1::foundation-model/x";

describe("Bedrock streaming refusals", () => {
    it("names a missing InvokeModelWithResponseStream permission", () => {
        const error = awsError(403, "AccessDeniedException", DENIED);
        expect(bedrockStreamRefusal(error)).toBe("permission");
        expect(classifyProviderFailure(error)).toEqual({
            kind: "key",
            status: 403,
            detail: "bedrock-stream-permission"
        });
    });

    it("reads the permission from the status and the action when no type came", () => {
        const error = Object.assign(new Error(DENIED), {
            statusCode: 403,
            responseBody: JSON.stringify({ message: DENIED })
        });
        expect(bedrockStreamRefusal(error)).toBe("permission");
    });

    it("leaves an AccessDeniedException about another action alone", () => {
        const error = awsError(
            403,
            "AccessDeniedException",
            "User: arn:aws:iam::123456789012:user/polar is not authorized to perform: bedrock:InvokeModel on resource: x"
        );
        expect(bedrockStreamRefusal(error)).toBeNull();
        expect(classifyProviderFailure(error).detail).toBeUndefined();
    });

    it("names a model that does not stream", () => {
        const error = awsError(400, "ValidationException", "This model doesn't support streaming.");
        expect(bedrockStreamRefusal(error)).toBe("no-streaming");
        expect(classifyProviderFailure(error)).toEqual({
            kind: "model",
            status: 400,
            detail: "bedrock-no-streaming"
        });
    });

    it("leaves a ValidationException that is not about streaming alone", () => {
        const error = awsError(400, "ValidationException", "Malformed input request: maxTokens must be at least 1.");
        expect(bedrockStreamRefusal(error)).toBeNull();
    });

    it("needs the exception name for a streaming sentence", () => {
        const error = Object.assign(new Error("x"), {
            statusCode: 400,
            responseBody: JSON.stringify({ message: "streaming is not supported" })
        });
        expect(bedrockStreamRefusal(error)).toBeNull();
    });

    it("finds the refusal inside a retry's last error", () => {
        const wrapped = Object.assign(new Error("failed after retries"), {
            lastError: awsError(403, "AccessDeniedException", DENIED)
        });
        expect(bedrockStreamRefusal(wrapped)).toBe("permission");
    });

    it("reads anything else as before", () => {
        expect(bedrockStreamRefusal(new Error("boom"))).toBeNull();
        expect(bedrockStreamRefusal(null)).toBeNull();
        expect(classifyProviderFailure(awsError(429, "ThrottlingException", "Too many requests")).kind).toBe("rate");
    });

    it("carries the detail through the stream and back", () => {
        const failure: PolarFailure = {
            code: "provider",
            kind: "key",
            provider: "Amazon Bedrock",
            slug: "amazon-bedrock",
            payer: "own",
            detail: "bedrock-stream-permission"
        };
        expect(decodePolarFailure(encodePolarFailure(failure))).toEqual(failure);
    });
});

describe("Bedrock model access", () => {
    const SAID =
        "anthropic.claude-opus-5-5 is not available for this account. You can explore other available models on Amazon Bedrock. For additional access options, contact AWS Sales.";

    it("reads a model the account is not entitled to as the model, not the key", () => {
        for (const status of [400, 403]) {
            const error = awsError(status, "AccessDeniedException", SAID);
            expect(bedrockModelAccessRefused(error)).toBe(true);
            expect(classifyProviderFailure(error)).toEqual({
                kind: "model",
                status,
                detail: "bedrock-model-access"
            });
        }
    });

    it("reads the documented exceptions by name", () => {
        expect(bedrockModelAccessRefused(awsError(404, "FTUFormNotFilled", "Model use case details have not been submitted for this account"))).toBe(true);
        expect(bedrockModelAccessRefused(awsError(403, "MPAgreementBeingCreated", "x"))).toBe(true);
    });

    it("needs the sentence to come from AWS", () => {
        const other = Object.assign(new Error("x"), {
            statusCode: 403,
            responseBody: JSON.stringify({ error: { message: "gpt-x is not available for this account" } })
        });
        expect(bedrockModelAccessRefused(other)).toBe(false);
    });

    it("leaves a plain permission refusal as the key's", () => {
        const error = awsError(403, "AccessDeniedException", "User: x is not authorized to perform: bedrock:InvokeModel on resource: y");
        expect(bedrockModelAccessRefused(error)).toBe(false);
        expect(classifyProviderFailure(error).kind).toBe("key");
    });
});

describe("Bedrock model identifier", () => {
    const INVALID = "The provided model identifier is invalid.";

    it("reads an id the Region does not answer to as the model, not the key", () => {
        const error = awsError(400, "ValidationException", INVALID);
        expect(bedrockModelIdInvalid(error)).toBe(true);
        expect(classifyProviderFailure(error)).toEqual({ kind: "model", status: 400, detail: "bedrock-model-id" });
    });

    it("needs it to be AWS's ValidationException", () => {
        const other = Object.assign(new Error(INVALID), {
            statusCode: 400,
            responseBody: JSON.stringify({ error: { message: INVALID } })
        });
        expect(bedrockModelIdInvalid(other)).toBe(false);
        expect(bedrockModelIdInvalid(awsError(400, "ValidationException", "maxTokens must be at least 1."))).toBe(false);
        expect(bedrockModelIdInvalid(awsError(403, "AccessDeniedException", INVALID))).toBe(false);
    });

    it("carries the detail through the stream and back", () => {
        const failure: PolarFailure = {
            code: "provider",
            kind: "model",
            provider: "Amazon Bedrock",
            slug: "amazon-bedrock",
            payer: "own",
            detail: "bedrock-model-id"
        };
        expect(decodePolarFailure(encodePolarFailure(failure))).toEqual(failure);
    });
});

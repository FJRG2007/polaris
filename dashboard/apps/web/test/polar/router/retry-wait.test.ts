/** The wait a refusal names, wherever the provider puts it. */

import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { retryAfterMs } from "@/lib/polar/router/retry-after";

const refusal = (headers: Record<string, string>, body = "{}") =>
    new APICallError({
        message: "limited",
        url: "https://example.test",
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: headers,
        responseBody: body
    });

describe("the wait of a 429", () => {
    it("is read from Google's body when no header names it", () => {
        const body = JSON.stringify({
            error: { code: 429, details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "31s" }] }
        });
        expect(retryAfterMs(refusal({}, body))).toBe(31_000);
    });

    it("is read from the header first", () => {
        expect(retryAfterMs(refusal({ "retry-after": "5" }, '{"retryDelay":"31s"}'))).toBe(5_000);
    });
});

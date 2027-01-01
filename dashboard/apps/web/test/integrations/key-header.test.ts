/**
 * A provider that reads its key from a header of its own is sent it there, on
 * every call, and nowhere else.
 */

import { describe, expect, it } from "vitest";
import { keyedFetch, keyHeaders } from "@/lib/integrations/key-header";

describe("a provider's key header", () => {
    it("is the usual one unless its record names another", () => {
        expect(keyHeaders("zenifra", "k")).toEqual({ authorization: "Bearer k" });
        expect(keyHeaders("hicap", "k")).toEqual({ "api-key": "k" });
    });

    it("leaves a client library's fetch alone for everyone else", () => {
        expect(keyedFetch("zenifra", "k", undefined)).toBeUndefined();
    });

    it("moves the key out of Authorization and refuses redirects", async () => {
        let sent: RequestInit | undefined;
        const base: typeof fetch = async (_input, init) => {
            sent = init;
            return new Response("{}");
        };
        await keyedFetch("hicap", "k", base)("https://api.hicap.ai/v1/chat/completions", {
            headers: { Authorization: "Bearer k", "content-type": "application/json" }
        });
        const headers = new Headers(sent?.headers);
        expect(headers.get("authorization")).toBeNull();
        expect(headers.get("api-key")).toBe("k");
        expect(headers.get("content-type")).toBe("application/json");
        expect(sent?.redirect).toBe("error");
    });
});

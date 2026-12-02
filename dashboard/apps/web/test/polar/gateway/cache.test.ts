/**
 * The gateway's response cache: what its key covers, the temperature gate,
 * and its bounds - entries, bytes, TTL, one owner's share - with every owner
 * kept to their own answers.
 */

import { describe, expect, it } from "vitest";
import { jsonSchema, tool, type ModelMessage } from "ai";
import {
    ResponseCache,
    cacheEligible,
    cacheHintOf,
    cacheKey,
    canonical,
    storedPart,
    type CachedAnswer,
    type CacheKeyInput,
    type Part
} from "@/lib/polar/gateway/cache";
import { DEFAULT_GATEWAY_SETTINGS, parseGatewaySettings } from "@/lib/polar/gateway/settings";

const messages: ModelMessage[] = [{ role: "user", content: "Hello" }];
const base: CacheKeyInput = { ownerId: "u1", profileId: null, profilePrompt: "", model: "m", messages, temperature: 0 };

function answer(text: string): CachedAnswer {
    return {
        parts: [{ type: "text-delta", id: "t", text } as Part],
        provider: "openrouter",
        model: "m",
        payer: "own"
    };
}

describe("the cache key", () => {
    it("is a SHA-256 that does not depend on key order or undefined fields", () => {
        const one = cacheKey({ ...base, topP: undefined });
        const two = cacheKey({ temperature: 0, messages, model: "m", profilePrompt: "", profileId: null, ownerId: "u1" });
        expect(one).toMatch(/^[0-9a-f]{64}$/);
        expect(one).toBe(two);
        expect(canonical({ b: 1, a: [new URL("https://x.test/a"), undefined] })).toEqual({ a: [{ $url: "https://x.test/a" }, null], b: 1 });
    });

    it("changes with the owner, the profile, its prompt, the model, the messages, the tools and each option", () => {
        const key = cacheKey(base);
        const variants: Partial<CacheKeyInput>[] = [
            { ownerId: "u2" },
            { profileId: "p1" },
            { profilePrompt: "Be brief." },
            { model: "other" },
            { messages: [{ role: "user", content: "Hello!" }] },
            { temperature: 0.1 },
            { maxOutputTokens: 10 },
            { seed: 1 },
            { stopSequences: ["x"] },
            { reasoning: "high" },
            { tools: { weather: tool({ description: "w", inputSchema: jsonSchema({ type: "object" }) }) } }
        ];
        const keys = variants.map((variant) => cacheKey({ ...base, ...variant }));
        for (const other of keys) expect(other).not.toBe(key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it("refuses a request it cannot read the same way twice", () => {
        expect(cacheKey({ ...base, messages: [{ role: "user", content: Promise.resolve("x") as never }] })).toBeNull();
    });
});

describe("whether a request is cached", () => {
    const on = { enabled: true, temperatureMax: 0.3 };

    it("is never while the deployment has it off", () => {
        expect(cacheEligible({ enabled: false, temperatureMax: 2 }, "on", 0)).toBe(false);
    });

    it("follows the temperature gate, an unset temperature reading as the provider's default", () => {
        expect(cacheEligible(on, null, 0.3)).toBe(true);
        expect(cacheEligible(on, null, 0.31)).toBe(false);
        expect(cacheEligible(on, null, undefined)).toBe(false);
        expect(cacheEligible(on, "on", undefined)).toBe(true);
        expect(cacheEligible(on, "on", 0.9)).toBe(false);
        expect(cacheEligible(on, "off", 0)).toBe(false);
    });

    it("reads X-Polar-Cache in any case, and nothing else", () => {
        expect(cacheHintOf(new Headers({ "X-Polar-Cache": "ON" }))).toBe("on");
        expect(cacheHintOf(new Headers({ "x-polar-cache": "off" }))).toBe("off");
        expect(cacheHintOf(new Headers({ "x-polar-cache": "maybe" }))).toBeNull();
        expect(cacheHintOf(new Headers())).toBeNull();
    });
});

describe("the cache's bounds", () => {
    const roomy = { maxEntries: 100, maxBytes: 10_000_000, ttlMs: 60_000 };

    it("hands an answer only to its owner", () => {
        const cache = new ResponseCache(roomy);
        cache.set("k", "u1", answer("mine"));
        expect(cache.get("k", "u1")?.parts).toHaveLength(1);
        expect(cache.get("k", "u2")).toBeNull();
    });

    it("forgets an answer once its TTL has passed", () => {
        const cache = new ResponseCache(roomy);
        cache.set("k", "u1", answer("x"), 1_000);
        expect(cache.get("k", "u1", 60_999)).not.toBeNull();
        expect(cache.get("k", "u1", 61_000)).toBeNull();
        expect(cache.size).toBe(0);
    });

    it("lets the least recently used go first past the entry cap", () => {
        const cache = new ResponseCache({ ...roomy, maxEntries: 4 });
        for (const key of ["a", "b", "c", "d"]) cache.set(key, `owner-${key}`, answer(key));
        cache.get("a", "owner-a");
        cache.set("e", "owner-e", answer("e"));
        expect(cache.size).toBe(4);
        expect(cache.get("b", "owner-b")).toBeNull();
        expect(cache.get("a", "owner-a")).not.toBeNull();
    });

    it("holds the byte cap, and keeps no answer too large for it", () => {
        const one = Buffer.byteLength(JSON.stringify(answer("x".repeat(100)))) + 2;
        const cache = new ResponseCache({ ...roomy, maxBytes: one * 30 });
        for (let index = 0; index < 50; index += 1) cache.set(`k${index}`, `o${index}`, answer("x".repeat(100)));
        expect(cache.usedBytes).toBeLessThanOrEqual(one * 30);
        expect(cache.set("big", "o", answer("x".repeat(one * 5)))).toBe(false);
    });

    it("keeps one owner to a share of the entries, so a busy client cannot push others out", () => {
        const cache = new ResponseCache({ ...roomy, maxEntries: 8 });
        cache.set("other", "quiet", answer("q"));
        for (let index = 0; index < 20; index += 1) cache.set(`busy${index}`, "busy", answer("b"));
        expect(cache.get("other", "quiet")).not.toBeNull();
        expect(cache.size).toBeLessThanOrEqual(3);
    });

    it("drops what no longer fits when the bounds shrink", () => {
        const cache = new ResponseCache(roomy);
        for (let index = 0; index < 10; index += 1) cache.set(`k${index}`, `o${index}`, answer("x"));
        cache.resize({ ...roomy, maxEntries: 3 });
        expect(cache.size).toBe(3);
    });

    it("keeps only the parts a wire reads, without provider metadata", () => {
        expect(storedPart({ type: "raw", rawValue: {} } as Part)).toBeNull();
        expect(storedPart({ type: "text-delta", id: "t", text: "a", providerMetadata: { x: { y: 1 } } } as Part)).toEqual({
            type: "text-delta",
            id: "t",
            text: "a"
        });
    });
});

describe("the gateway's settings", () => {
    it("read as off when never saved, or when the row no longer parses", () => {
        expect(parseGatewaySettings(null)).toEqual(DEFAULT_GATEWAY_SETTINGS);
        expect(parseGatewaySettings("{broken")).toEqual(DEFAULT_GATEWAY_SETTINGS);
        expect(parseGatewaySettings(JSON.stringify({ cache: { enabled: true, ttlSeconds: 1 } }))).toEqual(DEFAULT_GATEWAY_SETTINGS);
        expect(DEFAULT_GATEWAY_SETTINGS.cache.enabled).toBe(false);
        expect(DEFAULT_GATEWAY_SETTINGS.ollama.mode).toBe("off");
    });

    it("fill what a saved row leaves out with the defaults", () => {
        const read = parseGatewaySettings(JSON.stringify({ ollama: { mode: "key" } }));
        expect(read.ollama.mode).toBe("key");
        expect(read.cache).toEqual(DEFAULT_GATEWAY_SETTINGS.cache);
    });
});

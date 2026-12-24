import { describe, expect, it } from "vitest";
import { marketSearchSchema, marketWhere } from "@/lib/marketplace/search";

describe("marketSearchSchema", () => {
    it("applies defaults", () => {
        const parsed = marketSearchSchema.parse({});
        expect(parsed.q).toBe("");
        expect(parsed.take).toBe(24);
    });

    it("bounds the page size and rejects unknown kinds", () => {
        expect(() => marketSearchSchema.parse({ take: 500 })).toThrow();
        expect(() => marketSearchSchema.parse({ kind: "nope" })).toThrow();
    });
});

describe("marketWhere", () => {
    it("is empty without filters", () => {
        expect(marketWhere(marketSearchSchema.parse({}))).toEqual({});
    });

    it("filters by host and speed bands", () => {
        const host = marketWhere(marketSearchSchema.parse({ host: "bedrock" }));
        expect(JSON.stringify(host)).toContain(",bedrock,");
        const fast = JSON.stringify(marketWhere(marketSearchSchema.parse({ speed: "fast" })));
        expect(fast).toContain("\"gte\":80");
        const slow = JSON.stringify(marketWhere(marketSearchSchema.parse({ speed: "slow" })));
        expect(slow).toContain("\"lt\":35");
        const none = JSON.stringify(marketWhere(marketSearchSchema.parse({ speed: "unmeasured" })));
        expect(none).toContain("null");
    });

    it("filters context, price and flags", () => {
        const text = JSON.stringify(marketWhere(marketSearchSchema.parse({ minContext: 1000, maxPriceIn: 2, uncensored: true, openWeights: true })));
        expect(text).toContain("\"contextTokens\":{\"gte\":1000}");
        expect(text).toContain("\"priceIn\":{\"lte\":2}");
        expect(text).toContain("\"uncensored\":true");
        expect(text).toContain("\"openWeights\":true");
    });

    it("searches name, maker and id", () => {
        const text = JSON.stringify(marketWhere(marketSearchSchema.parse({ q: "llama" })));
        expect(text).toContain("name");
        expect(text).toContain("maker");
        expect(text).toContain("modelId");
    });
});

describe("marketWhere with several choices", () => {
    it("widens type, host, speed and license to any of the values", () => {
        const kinds = JSON.stringify(marketWhere(marketSearchSchema.parse({ kind: ["text", "image"] })));
        expect(kinds).toContain("\"kind\":{\"in\":[\"text\",\"image\"]}");
        const hosts = JSON.stringify(marketWhere(marketSearchSchema.parse({ host: ["bedrock", "vps"] })));
        expect(hosts).toContain(",bedrock,");
        expect(hosts).toContain(",vps,");
        expect(hosts).toContain("OR");
        const speeds = JSON.stringify(marketWhere(marketSearchSchema.parse({ speed: ["fast", "slow"] })));
        expect(speeds).toContain("\"gte\":80");
        expect(speeds).toContain("\"lt\":35");
        const licenses = JSON.stringify(marketWhere(marketSearchSchema.parse({ license: ["mit", "apache-2.0"] })));
        expect(licenses).toContain("\"equals\":\"mit\"");
        expect(licenses).toContain("\"equals\":\"apache-2.0\"");
    });

    it("still takes one license as a fragment to look for", () => {
        expect(JSON.stringify(marketWhere(marketSearchSchema.parse({ license: "apache" })))).toContain("\"contains\":\"apache\"");
    });

    it("treats an empty list as no filter and bounds the lists", () => {
        expect(marketWhere(marketSearchSchema.parse({ kind: [], host: [], speed: [], license: [] }))).toEqual({});
        expect(() => marketSearchSchema.parse({ kind: ["text", "bogus"] })).toThrow();
        expect(() => marketSearchSchema.parse({ license: new Array(13).fill("mit") })).toThrow();
    });
});

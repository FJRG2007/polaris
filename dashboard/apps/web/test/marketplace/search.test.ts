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

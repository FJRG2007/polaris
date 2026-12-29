import { describe, expect, it } from "vitest";
import type { MarketFacets } from "@/lib/marketplace/facets";
import { marketSearchSchema, marketWhere } from "@/lib/marketplace/search";
import { normalizeModelsDev, normalizeOpenRouter } from "@/lib/marketplace/normalize";
import { capabilitiesOf, catalogSortOf, catalogTabs, isDeprecated } from "@/lib/marketplace/catalog";

describe("catalog filtering", () => {
    it("asks for every capability, any of the providers, and both prices at zero for free", () => {
        const where = marketWhere(
            marketSearchSchema.parse({ capability: ["vision", "tools"], maker: ["A", "B"], free: true })
        );
        expect(where).toEqual({
            AND: [
                { inputs: { contains: ",image," } },
                { OR: [{ tags: { contains: ",tools," } }, { tags: { contains: ",function-calling," } }] },
                { maker: { in: ["A", "B"] } },
                { priceIn: 0, priceOut: 0 }
            ]
        });
    });

    it("refuses a capability it has no data for", () => {
        expect(marketSearchSchema.safeParse({ capability: ["telepathy"] }).success).toBe(false);
    });
});

describe("what a model can do", () => {
    it("is read from what the sources say, and nothing else", () => {
        const [dev] = normalizeModelsDev({
            p: {
                models: {
                    m: {
                        tool_call: true,
                        reasoning: false,
                        status: "deprecated",
                        limit: { context: 200_000 },
                        modalities: { input: ["text", "image"], output: ["text"] }
                    }
                }
            }
        });
        expect(capabilitiesOf(dev!)).toEqual(["vision", "tools", "longContext"]);
        expect(isDeprecated(dev!)).toBe(true);
        const [router] = normalizeOpenRouter({
            data: [{ id: "a/b", supported_parameters: ["reasoning", "structured_outputs"] }]
        });
        expect(capabilitiesOf(router!)).toEqual(["reasoning", "structured"]);
        expect(isDeprecated(router!)).toBe(false);
    });
});

describe("tabs and sort", () => {
    it("offers only the types with models behind them", () => {
        expect(catalogTabs(null)).toEqual([]);
        const facets = { kinds: { text: 3, image: 0, embedding: 1 } } as unknown as MarketFacets;
        expect(catalogTabs(facets)).toEqual(["text", "embedding"]);
    });

    it("names the sort in force, and none for one only a header sets", () => {
        expect(catalogSortOf(null)).toBe("newest");
        expect(catalogSortOf({ by: "priceOut", dir: "asc" })).toBe("priceOut");
        expect(catalogSortOf({ by: "score", dir: "desc" })).toBeNull();
    });
});

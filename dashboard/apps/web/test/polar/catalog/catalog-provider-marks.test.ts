/**
 * The table's providers cell: how many providers offer each model of a page,
 * and the names of the most common few for their marks, from one grouped read
 * bounded by the page.
 */

import { describe, expect, it, vi } from "vitest";

const groupBy = vi.fn();
vi.mock("@polaris/db", () => ({ prisma: { modelMarketEntry: { groupBy } } }));
vi.mock("@/lib/marketplace/picks", () => ({ targetOf: () => null }));

const { providerCounts, providerSummaries, PROVIDER_NAMES_MOST } =
    await import("@/lib/marketplace/providers");

describe("provider summaries", () => {
    it("counts every provider row and names the most common first", async () => {
        groupBy.mockResolvedValue([
            {
                modelKey: "example-large",
                source: "models.dev",
                maker: "Example Cloud",
                _count: { _all: 1 }
            },
            {
                modelKey: "example-large",
                source: "openrouter",
                maker: "Example Labs",
                _count: { _all: 2 }
            },
            { modelKey: "example-large", source: "bedrock", maker: "", _count: { _all: 1 } },
            { modelKey: "other", source: "models.dev", maker: "", _count: { _all: 1 } }
        ]);
        const cards = [
            { id: "models.dev:example/example-large", modelId: "example/example-large" },
            { id: "hf:nobody", modelId: "nobody/unlisted" }
        ];
        const summaries = await providerSummaries(cards);
        expect(summaries["models.dev:example/example-large"]).toEqual({
            count: 4,
            names: ["OpenRouter", "Amazon Bedrock", "Example Cloud"]
        });
        expect(summaries["hf:nobody"]).toEqual({ count: 0, names: [] });
        // One read, grouped by model and provider, for the page's models only.
        expect(groupBy).toHaveBeenCalledTimes(1);
        expect(groupBy.mock.calls[0]![0].by).toEqual(["modelKey", "source", "maker"]);
        expect(await providerCounts(cards)).toEqual({
            "models.dev:example/example-large": 4,
            "hf:nobody": 0
        });
    });

    it("keeps at most a few names, and asks nothing for an empty page", async () => {
        groupBy.mockReset();
        groupBy.mockResolvedValue(
            Array.from({ length: 12 }, (_, at) => ({
                modelKey: "m",
                source: "models.dev",
                maker: `Provider ${at}`,
                _count: { _all: 1 }
            }))
        );
        const summaries = await providerSummaries([{ id: "a", modelId: "x/m" }]);
        expect(summaries.a!.count).toBe(12);
        expect(summaries.a!.names).toHaveLength(PROVIDER_NAMES_MOST);
        groupBy.mockReset();
        expect(await providerSummaries([])).toEqual({});
        expect(groupBy).not.toHaveBeenCalled();
    });
});

/** What a picker says about a model, and how it narrows and sorts by it. */

import { describe, expect, it } from "vitest";
import * as facts from "@/lib/polar/model-facts";

const row = (name: string, known?: facts.ModelFacts) => ({ name, facts: known });
const names = (rows: { name: string }[]) => rows.map((entry) => entry.name);

describe("a model's facts", () => {
    it("keeps only what the catalog knows", () => {
        expect(facts.modelFacts({})).toEqual({});
        expect(
            facts.modelFacts({
                contextTokens: 200_000,
                providerContextTokens: 1_000_000,
                costInput: 0,
                costOutput: null,
                reasoning: false,
                attachment: true,
                inputs: ["text", "pdf"],
                releaseDate: null
            })
        ).toEqual({ context: 1_000_000, costIn: 0 });
        expect(facts.modelFacts({ attachment: true, inputs: [] })).toEqual({ images: true });
    });

    it("writes the window and the price, and no price it does not know", () => {
        expect(facts.contextLabel({ context: 131_072 }, "en-US")).toBe("131K");
        expect(facts.contextLabel({ context: 1_048_576 }, "en-US")).toBe("1.05M");
        expect(facts.contextLabel({}, "en-US")).toBeNull();
        expect(facts.priceLabel({ costIn: 3, costOut: 15 }, "en-US")).toBe("$3 / $15");
        expect(facts.priceLabel({ costIn: 0.1, costOut: 0.075 }, "en-US")).toBe("$0.10 / $0.075");
        expect(facts.priceLabel({ costIn: 3 }, "en-US")).toBeNull();
        expect(facts.priceLabel({ costIn: 0, costOut: 0 }, "en-US")).toBeNull();
    });
});

describe("narrowing and sorting", () => {
    const rows = [
        row("unknown"),
        row("small", { context: 8_000, costIn: 1, costOut: 1, released: "2026-01-01" }),
        row("free", { context: 32_000, costIn: 0, costOut: 0, reasoning: true }),
        row("large", {
            context: 1_000_000,
            costIn: 5,
            costOut: 25,
            released: "2026-11-01",
            reasoning: true,
            images: true
        })
    ];

    it("lets through what passes every filter", () => {
        expect(names(facts.filterModels(rows, []))).toHaveLength(4);
        expect(names(facts.filterModels(rows, ["reasoning"]))).toEqual(["free", "large"]);
        expect(names(facts.filterModels(rows, ["reasoning", "free"]))).toEqual(["free"]);
    });

    it("offers only the filters that tell the models apart", () => {
        expect(facts.usefulFilters(rows)).toEqual(["reasoning", "images", "free"]);
        expect(facts.usefulFilters([rows[2]!])).toEqual([]);
        expect(facts.usefulFilters([rows[0]!, rows[1]!])).toEqual([]);
    });

    it("puts what it cannot place last, in the order it came", () => {
        expect(names(facts.sortModels(rows, "suggested"))).toEqual(names(rows));
        expect(names(facts.sortModels(rows, "cheapest"))).toEqual([
            "free",
            "small",
            "large",
            "unknown"
        ]);
        expect(names(facts.sortModels(rows, "context"))).toEqual([
            "large",
            "free",
            "small",
            "unknown"
        ]);
        expect(names(facts.sortModels(rows, "newest"))).toEqual([
            "large",
            "small",
            "unknown",
            "free"
        ]);
    });
});

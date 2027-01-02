import type * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import {
    compareRanked,
    rankedPage,
    rankRows,
    TIER,
    type RankRow
} from "@/lib/marketplace/place-order";

const GIB = 1024 ** 3;

const HARDWARE: core.LocalHardware = {
    ramBytes: 32 * GIB,
    cpuCores: 16,
    gpus: [{ name: "Example GPU", vendor: "nvidia", vramBytes: 24 * GIB, unified: false }],
    freeDiskBytes: 500 * GIB
};

const PLACE = { hardware: HARDWARE, kvCacheType: "f16" as const };

function row(id: string, extra: Partial<RankRow> = {}): RankRow {
    return {
        id,
        kind: "text",
        modelId: `example-org/${id}`,
        weightsRepo: "",
        paramsB: 8,
        contextTokens: 8192,
        score: null,
        localFacts: null,
        ...extra
    };
}

const ids = (ranked: readonly { id: string }[]) => ranked.map((entry) => entry.id);

describe("best on a machine", () => {
    it("lists what runs well by score, then what does not fit, then the unknown", () => {
        const ranked = rankRows(
            [
                row("unknown", { paramsB: null }),
                row("huge", { paramsB: 400, score: 99 }),
                row("small", { paramsB: 3, score: 40 }),
                row("better", { paramsB: 8, score: 60 })
            ],
            PLACE,
            "best"
        );
        expect(ids(ranked)).toEqual(["better", "small", "huge", "unknown"]);
        expect(ranked.map((entry) => entry.tier)).toEqual([
            TIER.well,
            TIER.well,
            TIER.no,
            TIER.unknown
        ]);
    });

    it("trusts a speed the machine measured", () => {
        const ranked = rankRows(
            [row("a", { score: 90 }), row("b", { score: 10 })],
            {
                ...PLACE,
                measured: new Map([["example-org/a", { tokensPerSecond: 6 }]])
            },
            "best"
        );
        expect(ids(ranked)).toEqual(["b", "a"]);
        expect(ranked[1]!.tier).toBe(TIER.slow);
    });

    it("ranks nothing that is not a text model", () => {
        expect(rankRows([row("voice", { kind: "voice" })], PLACE, "best")[0]!.tier).toBe(
            TIER.unknown
        );
    });
});

describe("fastest on a machine", () => {
    it("orders by tokens a second", () => {
        const ranked = rankRows(
            [row("large", { paramsB: 20 }), row("small", { paramsB: 3 })],
            PLACE,
            "fastest"
        );
        expect(ids(ranked)).toEqual(["small", "large"]);
    });
});

describe("rankedPage", () => {
    const ranked = rankRows(
        ["e", "c", "a", "d", "b"].map((id) => row(id)),
        PLACE,
        "best"
    );

    it("walks ties by id without repeating or losing a row", () => {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const page: { ids: string[]; nextCursor: string | null } = rankedPage(ranked, cursor, 2);
            seen.push(...page.ids);
            cursor = page.nextCursor;
        } while (cursor);
        expect(seen).toEqual(["a", "b", "c", "d", "e"]);
    });

    it("carries on after the row it ended on even when that row is gone", () => {
        const first = rankedPage(ranked, null, 2);
        const without = ranked.filter((entry) => entry.id !== "b").sort(compareRanked);
        expect(rankedPage(without, first.nextCursor, 2).ids).toEqual(["c", "d"]);
    });

    it("starts again on a cursor it did not write", () => {
        expect(rankedPage(ranked, "nonsense", 2).ids).toEqual(["a", "b"]);
    });
});

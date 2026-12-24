/**
 * The estimates the marketplace shows before a download, and the file it
 * offers first: a fit leaves room, a load at the edge is tight, the disk is
 * checked against what is free, and the recommendation weighs quality against
 * what the machine holds.
 */

import type * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import * as estimate from "@/lib/polar/local-models/estimate";

const GIB = 1024 ** 3;

const machine = (ramGiB: number, vramGiB: number, freeDiskGiB?: number): core.LocalHardware => ({
    cpu: { model: "CPU", cores: 8 },
    ramBytes: ramGiB * GIB,
    gpus:
        vramGiB > 0
            ? [{ vendor: "nvidia", name: "Card", vramBytes: vramGiB * GIB, unified: false }]
            : [],
    ...(freeDiskGiB === undefined ? {} : { freeDiskBytes: freeDiskGiB * GIB })
});

const quant = (name: string, bits: number, sizeGiB: number) => ({
    quant: name,
    bits,
    sizeBytes: sizeGiB * GIB,
    blocked: null,
    files: [],
    sharded: false
});

/** An 8B model as the Hub lists it, four files from 2 to 16 GiB. */
const REPO = {
    paramsB: 8,
    projector: null,
    contextLength: 131_072,
    quants: [
        quant("Q2_K", 2.6, 3),
        quant("Q4_K_M", 4.6, 4.6),
        quant("Q6_K", 6.6, 6.2),
        quant("Q8_0", 8.5, 8),
        quant("F16", 16, 16)
    ]
};

describe("estimateQuant", () => {
    it("calls a load with room to spare on a 24 GiB card a fit, fast, all on the card", () => {
        const rated = estimate.estimateQuant(REPO, REPO.quants[1]!, machine(32, 24, 500), 8192);
        expect(rated.verdict).toBe("fits");
        expect(rated.placement).toBe("gpu");
        expect(rated.ramBytes).toBe(0);
        expect(rated.vramBytes).toBe(rated.memoryBytes);
        expect(rated.tokensPerSecond).toBeGreaterThan(25);
        expect(rated.diskOk).toBe(true);
        expect(rated.maxContext).toBeGreaterThan(8192);
    });

    it("calls a load split between the card and memory, or one at the card's edge, tight", () => {
        // 6 GiB card: 4.6 GiB of weights, the cache and the buffers spill into memory.
        expect(estimate.estimateQuant(REPO, REPO.quants[1]!, machine(16, 6), 8192)).toMatchObject({
            verdict: "tight",
            placement: "split"
        });
        // 7 GiB card: all of it on the card, with almost nothing left.
        expect(estimate.estimateQuant(REPO, REPO.quants[1]!, machine(16, 7), 8192)).toMatchObject({
            verdict: "tight",
            placement: "gpu"
        });
        expect(estimate.estimateQuant(REPO, REPO.quants[1]!, machine(16, 8), 8192).verdict).toBe(
            "fits"
        );
    });

    it("says no when neither the card nor the memory holds it, with no speed", () => {
        const rated = estimate.estimateQuant(REPO, REPO.quants[4]!, machine(8, 4), 8192);
        expect(rated.verdict).toBe("no");
        expect(rated.tokensPerSecond).toBe(0);
    });

    it("splits between card and memory and is slower than all on the card", () => {
        const card = estimate.estimateQuant(REPO, REPO.quants[3]!, machine(64, 24), 8192);
        const split = estimate.estimateQuant(REPO, REPO.quants[3]!, machine(64, 6), 8192);
        expect(split.placement).toBe("split");
        expect(split.vramBytes).toBeGreaterThan(0);
        expect(split.ramBytes).toBeGreaterThan(0);
        expect(split.tokensPerSecond).toBeLessThan(card.tokensPerSecond);
    });

    it("recomputes for a longer context: more memory, never a longer cap than the model was trained for", () => {
        const short = estimate.estimateQuant(REPO, REPO.quants[1]!, machine(32, 24), 4096);
        const long = estimate.estimateQuant(REPO, REPO.quants[1]!, machine(32, 24), 65_536);
        expect(long.memoryBytes).toBeGreaterThan(short.memoryBytes);
        const trained = estimate.estimateQuant(
            { ...REPO, contextLength: 8192 },
            REPO.quants[1]!,
            machine(128, 80),
            8192
        );
        expect(trained.maxContext).toBe(8192);
    });

    it("checks the disk against the file and the projector, with a spare GiB", () => {
        const withProjector = {
            ...REPO,
            projector: { path: "mmproj.gguf", sizeBytes: 1 * GIB, sha256: null }
        };
        const rated = estimate.estimateQuant(
            withProjector,
            REPO.quants[1]!,
            machine(32, 24, 6),
            8192
        );
        expect(rated.diskNeededBytes).toBe(5.6 * GIB);
        expect(rated.diskFreeBytes).toBe(6 * GIB);
        expect(rated.diskOk).toBe(false);
        expect(estimate.diskFits(undefined, 100 * GIB)).toBe(true);
    });
});

describe("recommendQuant", () => {
    const pick = (hardware: core.LocalHardware, repo = REPO) =>
        estimate.recommendQuant(repo.quants, estimate.estimateRepo(repo, hardware, 8192));

    it("takes the best quality in the 4 to 6 bit band that fits, not the largest file", () => {
        expect(pick(machine(128, 80, 500))).toBe("Q6_K");
    });

    it("steps down to a smaller file on a smaller card", () => {
        expect(pick(machine(16, 8, 500))).toBe("Q4_K_M");
    });

    it("offers the smallest file when nothing fits", () => {
        expect(pick(machine(2, 0, 500))).toBe("Q2_K");
    });

    it("skips files that cannot be downloaded or do not fit on the disk", () => {
        const blocked = {
            ...REPO,
            quants: REPO.quants.map((entry) =>
                entry.quant === "Q6_K" ? { ...entry, blocked: "sharded" as const } : entry
            )
        };
        expect(pick(machine(128, 80, 500), blocked)).toBe("Q4_K_M");
        expect(pick(machine(128, 80, 5.5))).toBe("Q2_K");
        expect(pick(machine(128, 80, 1))).toBeNull();
    });

    it("rates a Hub file on the engine handed more of the machine's cards", () => {
        const amd: core.LocalHardware = {
            cpu: { model: "CPU", cores: 8 },
            ramBytes: 32 * GIB,
            gpus: [{ vendor: "amd", name: "Card", vramBytes: 16 * GIB, unified: false }]
        };
        expect(estimate.engineFor(amd)).toBe("llamacpp");
        expect(estimate.engineFor(machine(32, 16))).toBe("ollama");
    });
});

// @vitest-environment jsdom

/**
 * A model that runs locally, on its marketplace card: no per-token price but
 * "Free", its parameters and context from the model's published data, its
 * files and sizes, and the speed and memory on the place picked - or, where
 * there is no figure, "Not measured" with the reason. The download dialog
 * opens on the place picked on the marketplace.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickFactsTarget } from "@/components/polar/model-market-facts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { DownloadDialog } from "@/components/polar/model-market-download";
import { ModelCard, paramsLabel, type CardFacts } from "@/components/polar/model-market-card";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const GIB = 1024 ** 3;

const MODEL = {
    id: "huggingface:owner/Model-8B-GGUF",
    source: "huggingface",
    modelId: "owner/Model-8B-GGUF",
    maker: "owner",
    name: "Model-8B-GGUF",
    description: "",
    inputs: "",
    outputs: "",
    kind: "text",
    contextTokens: null,
    priceIn: null,
    priceOut: null,
    tokensPerSec: null,
    speedSource: "",
    openWeights: true,
    uncensored: false,
    license: "",
    tags: "",
    hosts: ",huggingface,",
    paramsB: 8,
    releasedAt: null,
    use: null,
    added: false
} as unknown as MarketItem;

const FACTS: CardFacts["facts"] = {
    id: "owner/Model-8B-GGUF",
    paramsB: 8.03,
    contextLength: 131_072,
    format: "gguf",
    gated: false,
    quants: [
        { quant: "Q4_K_M", bits: 4.6, sizeBytes: 4.9 * GIB, blocked: null },
        { quant: "Q8_0", bits: 8.5, sizeBytes: 8.5 * GIB, blocked: null }
    ],
    projectorBytes: 0,
    weightsBytes: 0,
    shape: null,
    missing: { params: null, context: null }
};

/** A badge's title: the badge wraps its text in its own element. */
const badgeTitle = (text: string) =>
    screen.getByText(text).closest("[data-badge]")!.getAttribute("title");

function card(local: CardFacts | undefined) {
    return render(
        <MessagesWrapper>
            <ModelCard
                model={MODEL}
                busy={false}
                onToggle={() => undefined}
                onUse={() => undefined}
                hfConnected={null}
                onConnectHf={() => undefined}
                onDownload={() => undefined}
                local={local}
            />
        </MessagesWrapper>
    );
}

describe("a local model's card", () => {
    it("shows Free, published parameters and context, its files and its speed on the picked place", () => {
        card({
            facts: FACTS,
            refusal: null,
            target: { name: "Desk", measured: true },
            fit: {
                quant: "Q4_K_M",
                build: false,
                verdict: "fits",
                tokensPerSecond: 41.6,
                memoryBytes: 6 * GIB,
                diskNeededBytes: 4.9 * GIB,
                diskOk: true,
                maxContext: 32_768,
                engine: "llamacpp"
            }
        });
        expect(screen.getByText("Free")).toBeTruthy();
        expect(screen.queryByText("n/a")).toBeNull();
        expect(screen.getByText("8B")).toBeTruthy();
        expect(screen.getByText((131_072).toLocaleString())).toBeTruthy();
        expect(screen.getByText(/2 files \(Q4_K_M - Q8_0\)/)).toBeTruthy();
        expect(badgeTitle("~42 tokens/s")).toBe("Estimated on Desk");
        expect(screen.getByText(/On Desk: Q4_K_M takes/).textContent).toMatch(
            /Fastest there on llama\.cpp\./
        );
        expect(screen.queryByText("Not measured")).toBeNull();
    });

    it("says Not measured with the reason when the picked machine has not reported its memory", () => {
        card({ facts: FACTS, refusal: null, target: { name: "Desk", measured: false }, fit: null });
        expect(badgeTitle("Not measured")).toBe("This machine has not reported its memory yet.");
        // The published facts still show.
        expect(screen.getByText("8B")).toBeTruthy();
    });

    it("explains a missing context instead of leaving a bare n/a", () => {
        card({
            facts: { ...FACTS, contextLength: null, missing: { params: null, context: "gated" } },
            refusal: null,
            target: null,
            fit: null
        });
        expect(screen.getByText("n/a").closest("dd")!.getAttribute("title")).toMatch(/gated/);
        expect(badgeTitle("Not measured")).toMatch(/nowhere to run it/);
    });

    it("sizes a full-weights repository as a build to download", () => {
        card({
            facts: { ...FACTS, format: "weights", quants: [], weightsBytes: 16 * GIB },
            refusal: null,
            target: { name: "Desk", measured: true },
            fit: {
                quant: "Q4_K_M",
                build: true,
                verdict: "tight",
                tokensPerSecond: 9,
                memoryBytes: 5 * GIB,
                diskNeededBytes: 4.6 * GIB,
                diskOk: true,
                maxContext: 8192,
                engine: "ollama"
            }
        });
        expect(screen.getByText(/Full weights only/)).toBeTruthy();
        expect(screen.getByText(/a Q4_K_M build would take about/)).toBeTruthy();
    });

    it("labels parameters the way a person reads them", () => {
        expect(paramsLabel(0.27)).toBe("270M");
        expect(paramsLabel(7.61)).toBe("7.6B");
        expect(paramsLabel(70.6)).toBe("71B");
    });
});

describe("the place the estimates are for", () => {
    const targets = [
        {
            kind: "server" as const,
            id: "s1",
            name: null,
            reason: "engine-off" as const,
            measured: true
        },
        { kind: "computer" as const, id: "c1", name: "Desk", reason: null, measured: true }
    ];

    it("is the one kept, else a ready measured one", () => {
        expect(pickFactsTarget(targets, "server:s1")!.id).toBe("s1");
        expect(pickFactsTarget(targets, null)!.id).toBe("c1");
        expect(pickFactsTarget([], null)).toBeNull();
    });

    it("is the place the download dialog opens on", async () => {
        const plan = {
            context: 8192,
            repo: {
                id: "owner/Model-8B-GGUF",
                format: "gguf",
                gated: false,
                paramsB: 8,
                architecture: null,
                contextLength: 131_072,
                uses: [],
                license: null,
                projector: null,
                totalBytes: 0,
                quants: [
                    {
                        quant: "Q4_K_M",
                        bits: 4.6,
                        sizeBytes: 4.9 * GIB,
                        sharded: false,
                        blocked: null,
                        files: []
                    }
                ]
            },
            targets: targets.map((entry) => ({
                ...entry,
                estimates: [],
                recommended: "Q4_K_M",
                downloads: []
            }))
        };
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(JSON.stringify(plan), { status: 200 }))
        );
        render(
            <MessagesWrapper>
                <DownloadDialog
                    repoId="owner/Model-8B-GGUF"
                    name="Model"
                    initialTarget="server:s1"
                    onClose={() => undefined}
                    onSearchBuilds={() => undefined}
                />
            </MessagesWrapper>
        );
        await waitFor(() =>
            expect(screen.getByRole("button", { name: /This server/ })).toBeTruthy()
        );
    });
});

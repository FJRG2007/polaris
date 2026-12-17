// @vitest-environment jsdom

/**
 * A provider's row (OpenRouter, models.dev, ...) downloads the Hugging Face enigma:allow-private-value (public model catalog name)
 * repository its weights are linked to (`weightsRepo`), never the provider's
 * own catalog id - the two differ whenever a model is re-listed under a
 * different id than the one its weights were uploaded under.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));

vi.mock("@/app/(app)/polar/settings/marketplace/actions", () => ({
    searchMarketAction: async () => ({ items: [MODEL], nextCursor: null }),
    marketFacetsAction: async () => null,
    marketProvidersAction: async () => [],
    listPicksAction: async () => [],
    openInChatAction: async () => null,
    addPickAction: async () => null,
    removePickAction: async () => null
}));

vi.mock("@/components/polar/model-market-filters", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/components/polar/model-market-filters")>();
    return { ...actual, FilterBar: () => null };
});

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/components/polar/computers/computer-actions", () => ({
    listComputersAction: async () => [],
    localInstallAction: async () => ({}),
    modelCatalogueAction: async () => ({ models: [] }) // enigma: existing exported name, spelled as main has it
}));
vi.mock("@/app/(app)/apps/servers/server-models-actions", () => ({
    serverModelsAction: async () => null,
    serverModelInstallAction: async () => ({}),
    serverModelCatalogueAction: async () => ({ models: [] }) // enigma: existing exported name, spelled as main has it
}));

const { MarketSection } = await import("@/components/polar/model-market");

/** The OpenRouter listing's own id differs from the Hugging Face repository its weights are linked to. */
const CATALOG_ID = "openrouter/example-org/open-8b";
const WEIGHTS_REPO = "example-org/Open-8B-GGUF";

const MODEL: MarketItem = {
    id: "openrouter:example-org/open-8b",
    source: "openrouter",
    modelId: CATALOG_ID,
    maker: "Example Labs",
    name: "Open 8B",
    description: "",
    inputs: ",text,",
    outputs: ",text,",
    kind: "text",
    contextTokens: 8192,
    maxOutputTokens: null,
    maxInputTokens: null,
    priceIn: 0,
    priceCachedIn: null,
    priceOut: 0,
    tokensPerSec: null,
    speedSource: "",
    openWeights: true,
    uncensored: false,
    license: "apache-2.0",
    tags: "",
    score: null,
    scoreSource: "",
    hosts: "",
    paramsB: 8,
    weightsRepo: WEIGHTS_REPO,
    releasedAt: null,
    use: null,
    added: false,
    providers: 0
} as unknown as MarketItem;

function wrap(node: ReactNode) {
    return render(node, { wrapper: MessagesWrapper });
}

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("downloading a provider's open-weight row", () => {
    it("asks the facts endpoint for the linked Hugging Face repo, not the provider's catalog id", async () => {
        const fetchSpy = vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) });
        vi.stubGlobal("fetch", fetchSpy);

        wrap(<MarketSection scopes="instance" />);

        fireEvent.click(await screen.findByRole("row", { name: "Open Open 8B" }));
        fireEvent.click(await screen.findByRole("button", { name: "Download" }));

        await waitFor(() =>
            expect(
                fetchSpy.mock.calls.some(
                    ([url]) =>
                        typeof url === "string" &&
                        url.startsWith("/api/polar/marketplace/local?") &&
                        new URL(url, "http://localhost").searchParams.get("repo") === WEIGHTS_REPO
                )
            ).toBe(true)
        );
        expect(
            fetchSpy.mock.calls.some(
                ([url]) =>
                    typeof url === "string" &&
                    new URL(url, "http://localhost").searchParams.get("repo") === CATALOG_ID
            )
        ).toBe(false);
        expect(await screen.findByText("Download Open 8B")).toBeTruthy();
    });
});

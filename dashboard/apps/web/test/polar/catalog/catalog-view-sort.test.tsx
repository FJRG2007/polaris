// @vitest-environment jsdom

/**
 * The table is the marketplace's only view: there is no layout to pick, a
 * layout kept by an older version ("cards") is ignored, and a header's sort
 * always reaches the server's order.
 */

import { MessagesWrapper } from "../../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const searchMarketAction =
    vi.fn<(input: unknown) => Promise<{ items: MarketItem[]; nextCursor: string | null }>>();

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));

vi.mock("@/app/(app)/polar/settings/marketplace/actions", () => ({
    searchMarketAction: (input: unknown) => searchMarketAction(input),
    marketFacetsAction: async () => null,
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
    modelCatalogueAction: async () => ({ models: [] })
}));
vi.mock("@/app/(app)/polar/settings/local-models/server-models-actions", () => ({
    serverModelsAction: async () => null,
    serverModelInstallAction: async () => ({}),
    serverModelCatalogueAction: async () => ({ models: [] })
}));

const { MarketSection } = await import("@/components/polar/model-market");

function model(id: string, name: string, priceIn: number): MarketItem {
    return {
        id,
        source: "models.dev",
        modelId: id,
        maker: "Example Labs",
        name,
        description: "",
        inputs: ",text,",
        outputs: ",text,",
        kind: "text",
        contextTokens: 100_000,
        maxOutputTokens: null,
        maxInputTokens: null,
        priceIn,
        priceCachedIn: null,
        priceOut: null,
        tokensPerSec: null,
        speedSource: "",
        openWeights: false,
        uncensored: false,
        license: "",
        tags: "",
        score: null,
        scoreSource: "",
        hosts: "",
        paramsB: null,
        releasedAt: null,
        use: null,
        added: false,
        providers: 0
    } as unknown as MarketItem;
}

const ITEMS = [model("models.dev:a", "Model A", 1), model("models.dev:b", "Model B", 2)];

afterEach(() => {
    cleanup();
    searchMarketAction.mockReset();
    vi.unstubAllGlobals();
});

function lastSort() {
    const [input] = searchMarketAction.mock.calls.at(-1)!;
    return (input as { sort: unknown }).sort;
}

describe("the table is the only view", () => {
    it("draws the table at once, with no layout toggle, even with a stored cards preference", async () => {
        // What an older version kept for a browser that picked the cards.
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => (key === "polaris.market.view" ? "cards" : null),
            setItem: () => undefined,
            removeItem: () => undefined
        });
        searchMarketAction.mockResolvedValue({ items: ITEMS, nextCursor: null });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));

        render(<MarketSection scopes="instance" />, { wrapper: MessagesWrapper });

        expect(await screen.findByRole("table", { name: "Models" })).toBeTruthy();
        expect(await screen.findByRole("row", { name: "Open Model A" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Cards" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Table" })).toBeNull();
        expect(screen.queryByRole("group", { name: "Layout" })).toBeNull();
    });

    it("sends the sort a header picks, and drops it on the third press", async () => {
        searchMarketAction.mockResolvedValue({ items: ITEMS, nextCursor: null });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));

        render(<MarketSection scopes="instance" />, { wrapper: MessagesWrapper });

        await waitFor(() => expect(searchMarketAction).toHaveBeenCalled());
        expect(lastSort()).toBeNull();

        const priceHeader = await screen.findByRole("button", { name: "Input $/M" });
        fireEvent.click(priceHeader);
        await waitFor(() => expect(lastSort()).toEqual({ by: "priceIn", dir: "asc" }));
        fireEvent.click(screen.getByRole("button", { name: "Input $/M" }));
        await waitFor(() => expect(lastSort()).toEqual({ by: "priceIn", dir: "desc" }));
        fireEvent.click(screen.getByRole("button", { name: "Input $/M" }));
        await waitFor(() => expect(lastSort()).toBeNull());
    });
});

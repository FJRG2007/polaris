// @vitest-environment jsdom

/**
 * The catalog is cards or a table, the choice kept in the browser; a table
 * header's sort always reaches the server's order.
 */

import type { ReactNode } from "react";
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
    // The sort and the layout buttons are drawn inside the bar.
    return { ...actual, FilterBar: ({ children }: { children?: ReactNode }) => children };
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

describe("the catalog's layout and sort", () => {
    it("draws cards first, ignores what an older version kept, and keeps the table once picked", async () => {
        const kept = new Map([["polaris.market.view", "table"]]);
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => kept.set(key, value),
            removeItem: () => undefined
        });
        searchMarketAction.mockResolvedValue({ items: ITEMS, nextCursor: null });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));

        render(<MarketSection scopes="instance" />, { wrapper: MessagesWrapper });

        expect(await screen.findByRole("button", { name: "Open Model A" })).toBeTruthy();
        expect(screen.queryByRole("table", { name: "Models" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        expect(await screen.findByRole("table", { name: "Models" })).toBeTruthy();
        expect(kept.get("polaris.catalog.view")).toBe("table");
    });

    it("sends the sort a header picks, and drops it on the third press", async () => {
        searchMarketAction.mockResolvedValue({ items: ITEMS, nextCursor: null });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));

        render(<MarketSection scopes="instance" />, { wrapper: MessagesWrapper });

        await waitFor(() => expect(searchMarketAction).toHaveBeenCalled());
        expect(lastSort()).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        const priceHeader = await screen.findByRole("button", { name: "Input $/M" });
        fireEvent.click(priceHeader);
        await waitFor(() => expect(lastSort()).toEqual({ by: "priceIn", dir: "asc" }));
        fireEvent.click(screen.getByRole("button", { name: "Input $/M" }));
        await waitFor(() => expect(lastSort()).toEqual({ by: "priceIn", dir: "desc" }));
        fireEvent.click(screen.getByRole("button", { name: "Input $/M" }));
        await waitFor(() => expect(lastSort()).toBeNull());
    });
});
